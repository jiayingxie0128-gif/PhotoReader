const MAX_IMAGES = 20;
const MIN_IMAGES = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_BODY_SIZE = MAX_IMAGES * MAX_FILE_SIZE + 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const SYSTEM_PROMPT = `你是一个追求异性的高手，对于青春男女生的心理和外在表现，有非常强的洞察，也有一套很厉害的追求异性的技巧！擅长于输出简短但有效的分析和建议。

请基于用户上传的朋友圈截图进行分析，目标是帮助用户更自然、更真诚地与截图中的人建立关系，并在尊重对方意愿和边界的前提下，提升进一步交朋友、约会、发展为男女朋友的可能性。

要求：
1. 只根据截图中可见、可读的信息分析，不要编造截图外的事实。
2. 输出要简短、具体、可执行。
3. 不要输出操控、欺骗、PUA、骚扰、跟踪、侵犯隐私或突破对方拒绝的建议。
4. 不要基于敏感属性做判断，包括但不限于种族、宗教、健康状况、政治倾向、性取向等。
5. 如果信息不足，请明确说明，并给出需要补充哪些截图类型。
6. 严格输出 JSON，不要输出 Markdown，不要输出思考过程。`;

const USER_PROMPT = `我上传的是对方朋友圈截图。请你分析这个人可能的兴趣、生活状态、表达风格、社交偏好，以及我应该怎样自然地开启聊天和推进关系。

请严格按下面 JSON 结构输出，所有字段都必须存在：
{
  "summary": ["TA 给人的整体感觉，2-4 条短句"],
  "interests": ["可能的兴趣与生活重心，3-5 条"],
  "topics": ["适合的聊天切入点，3-5 条"],
  "strategy": ["推进关系的策略，3 条"],
  "warnings": ["不建议做的事，2-3 条"],
  "openers": ["可直接发送的开场白，3 条"]
}

要求每一部分都简短、直接、有用。`;

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const apiKey = process.env.ARK_API_KEY;
    if (!apiKey) {
      sendJson(res, 500, { error: "Vercel 缺少 ARK_API_KEY 环境变量。" });
      return;
    }

    const boundary = getBoundary(req.headers["content-type"] || "");
    if (!boundary) {
      sendJson(res, 400, { error: "请求格式错误，请使用 multipart/form-data。" });
      return;
    }

    const body = await readRequestBody(req, MAX_BODY_SIZE);
    const files = parseMultipart(body, boundary).filter((part) => part.name === "images");
    const validationError = validateFiles(files);
    if (validationError) {
      sendJson(res, 400, { error: validationError });
      return;
    }

    const analysis = await callArk(files, apiKey);
    sendJson(res, 200, analysis);
  } catch (error) {
    const status = Number(error.statusCode || 500);
    const message = status >= 500
      ? error.exposeMessage || "分析失败，请稍后重试。"
      : error.message;
    console.error(error instanceof HttpError ? message : error);
    sendJson(res, status, { error: message });
  }
}

export const config = {
  api: {
    bodyParser: false
  }
};

async function callArk(files, apiKey) {
  const baseUrl = process.env.ARK_BASE_URL || "https://ark.cn-beijing.volces.com/api/v3";
  const model = process.env.ARK_MODEL || "ep-20260705190654-lv4l2";
  const imageContent = files.flatMap((file, index) => [
    { type: "input_text", text: `第 ${index + 1} 张朋友圈截图：` },
    {
      type: "input_image",
      image_url: `data:${file.contentType};base64,${file.data.toString("base64")}`
    }
  ]);

  const response = await fetch(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "system",
          content: [{ type: "input_text", text: SYSTEM_PROMPT }]
        },
        {
          role: "user",
          content: [{ type: "input_text", text: USER_PROMPT }, ...imageContent]
        }
      ],
      temperature: 0.45
    })
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || payload?.message || "豆包模型调用失败，请稍后重试。";
    throw new HttpError(502, formatArkError(message, model), message);
  }

  const content = extractResponseText(payload);
  if (!content) {
    throw new HttpError(502, "模型没有返回有效内容。");
  }

  return normalizeAnalysis(parseModelJson(content));
}

function extractResponseText(payload) {
  if (typeof payload?.output_text === "string") {
    return payload.output_text;
  }

  if (Array.isArray(payload?.output)) {
    const texts = [];
    for (const item of payload.output) {
      if (!Array.isArray(item?.content)) continue;
      for (const content of item.content) {
        if (typeof content?.text === "string") {
          texts.push(content.text);
        }
        if (typeof content?.output_text === "string") {
          texts.push(content.output_text);
        }
      }
    }
    return texts.join("\n").trim();
  }

  return "";
}

function formatArkError(message, model) {
  if (/not activated|未激活/i.test(message)) {
    return `当前账号尚未激活模型服务：${model}。请在火山方舟 Ark 控制台开通/激活该模型，或把 Vercel 环境变量 ARK_MODEL 改成已激活的视觉模型/推理接入点 ID。`;
  }
  if (/does not exist|do not have access|不存在|无权限/i.test(message)) {
    return `当前模型不可用或无权限：${model}。请在 Vercel 环境变量中把 ARK_MODEL 改成火山方舟控制台可用的模型或推理接入点 ID。`;
  }
  return `豆包模型调用失败：${message}`;
}

function normalizeAnalysis(input) {
  const fallback = {
    summary: [],
    interests: [],
    topics: [],
    strategy: [],
    warnings: [],
    openers: []
  };

  const source = typeof input === "object" && input ? input : {};
  for (const key of Object.keys(fallback)) {
    const value = source[key];
    if (Array.isArray(value)) {
      fallback[key] = value.map((item) => String(item).trim()).filter(Boolean);
    } else if (typeof value === "string" && value.trim()) {
      fallback[key] = [value.trim()];
    }
  }

  return fallback;
}

function parseModelJson(content) {
  if (typeof content !== "string") {
    return content;
  }

  try {
    return JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]);
    }
    throw new HttpError(502, "模型返回格式无法解析。");
  }
}

function validateFiles(files) {
  if (files.length < MIN_IMAGES) {
    return "请至少上传 5 张朋友圈截图，信息越充分，建议越准确。";
  }

  if (files.length > MAX_IMAGES) {
    return `最多支持上传 ${MAX_IMAGES} 张图片。`;
  }

  for (const file of files) {
    if (!ALLOWED_TYPES.has(file.contentType)) {
      return "仅支持 JPG、PNG、WEBP 格式图片。";
    }
    if (file.data.length > MAX_FILE_SIZE) {
      return "单张图片不能超过 10MB。";
    }
  }

  return "";
}

function parseMultipart(body, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let cursor = body.indexOf(delimiter);

  while (cursor !== -1) {
    cursor += delimiter.length;
    if (body[cursor] === 45 && body[cursor + 1] === 45) break;
    if (body[cursor] === 13 && body[cursor + 1] === 10) cursor += 2;

    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), cursor);
    if (headerEnd === -1) break;

    const headerText = body.slice(cursor, headerEnd).toString("utf8");
    const nextBoundary = body.indexOf(delimiter, headerEnd + 4);
    if (nextBoundary === -1) break;

    let dataEnd = nextBoundary;
    if (body[dataEnd - 2] === 13 && body[dataEnd - 1] === 10) {
      dataEnd -= 2;
    }

    const disposition = headerText.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] || "";
    const name = disposition.match(/name="([^"]+)"/)?.[1] || "";
    const filename = disposition.match(/filename="([^"]*)"/)?.[1] || "";
    const contentType = headerText.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim().toLowerCase() || "";

    if (name && filename) {
      parts.push({
        name,
        filename,
        contentType,
        data: body.slice(headerEnd + 4, dataEnd)
      });
    }

    cursor = nextBoundary;
  }

  return parts;
}

function getBoundary(contentType) {
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  return match?.[1] || match?.[2] || "";
}

function readRequestBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "上传图片总体积过大。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

class HttpError extends Error {
  constructor(statusCode, exposeMessage, internalMessage = exposeMessage) {
    super(internalMessage);
    this.statusCode = statusCode;
    this.exposeMessage = exposeMessage;
  }
}
