const MIN_IMAGES = 5;
const MAX_IMAGES = 20;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const COMPRESS_MAX_EDGE = 1600;
const COMPRESS_TARGET_SIZE = 520 * 1024;
const COMPRESS_MIN_QUALITY = 0.46;
const COMPRESS_START_QUALITY = 0.78;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const input = document.querySelector("#imageInput");
const countText = document.querySelector("#countText");
const message = document.querySelector("#message");
const previewGrid = document.querySelector("#previewGrid");
const analyzeButton = document.querySelector("#analyzeButton");
const clearButton = document.querySelector("#clearButton");
const reanalyzeButton = document.querySelector("#reanalyzeButton");
const loading = document.querySelector("#loading");
const result = document.querySelector("#result");
const resultGrid = document.querySelector("#resultGrid");

let images = [];
let isAnalyzing = false;

const resultSections = [
  ["summary", "TA 给人的整体感觉"],
  ["interests", "可能的兴趣与生活重心"],
  ["topics", "适合的聊天切入点"],
  ["strategy", "推进关系的策略"],
  ["warnings", "不建议做的事"],
  ["openers", "可直接发送的开场白"]
];

input.addEventListener("change", () => {
  addFiles(Array.from(input.files || []));
  input.value = "";
});

analyzeButton.addEventListener("click", analyze);
reanalyzeButton.addEventListener("click", analyze);
clearButton.addEventListener("click", clearImages);

function addFiles(files) {
  clearMessage();

  for (const file of files) {
    const error = validateFile(file);
    if (error) {
      setMessage(error, true);
      continue;
    }

    if (images.length >= MAX_IMAGES) {
      setMessage(`最多支持上传 ${MAX_IMAGES} 张图片。`, true);
      break;
    }

    images.push({
      id: crypto.randomUUID(),
      file,
      url: URL.createObjectURL(file)
    });
  }

  render();
}

function validateFile(file) {
  if (!ALLOWED_TYPES.has(file.type)) {
    return "仅支持 JPG、PNG、WEBP 格式图片。";
  }
  if (file.size > MAX_FILE_SIZE) {
    return "单张图片不能超过 10MB。";
  }
  return "";
}

function render() {
  countText.textContent = `已上传 ${images.length} 张`;
  analyzeButton.disabled = isAnalyzing || images.length < MIN_IMAGES;
  clearButton.disabled = isAnalyzing || images.length === 0;
  input.disabled = isAnalyzing;

  if (!message.textContent) {
    if (images.length < MIN_IMAGES) {
      setMessage("请至少上传 5 张朋友圈截图，信息越充分，建议越准确。");
    } else {
      setMessage("图片已准备好，可以开始分析。");
    }
  }

  previewGrid.innerHTML = images.map((image) => `
    <div class="preview-card">
      <img src="${image.url}" alt="已上传的朋友圈截图" />
      <button type="button" data-id="${image.id}" aria-label="删除这张图片">×</button>
    </div>
  `).join("");

  previewGrid.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => removeImage(button.dataset.id));
  });
}

function removeImage(id) {
  if (isAnalyzing) return;
  const image = images.find((item) => item.id === id);
  if (image) URL.revokeObjectURL(image.url);
  images = images.filter((item) => item.id !== id);
  clearMessage();
  render();
}

function clearImages() {
  if (isAnalyzing) return;
  images.forEach((image) => URL.revokeObjectURL(image.url));
  images = [];
  result.hidden = true;
  resultGrid.innerHTML = "";
  clearMessage();
  render();
}

async function analyze() {
  if (images.length < MIN_IMAGES || isAnalyzing) return;

  isAnalyzing = true;
  loading.hidden = false;
  result.hidden = true;
  clearMessage();
  setMessage("正在认真读 TA 的朋友圈...");
  render();

  try {
    const formData = new FormData();
    const compressedImages = await Promise.all(images.map((image) => compressImage(image.file)));
    compressedImages.forEach((file, index) => {
      formData.append("images", file, `moment-${index + 1}.jpg`);
    });

    const response = await fetch("/api/analyze", {
      method: "POST",
      body: formData
    });

    const responseText = await response.text();
    const data = parseJson(responseText);
    if (!response.ok) {
      throw new Error(data.error || getHttpErrorMessage(response.status, responseText));
    }

    renderResult(data);
    setMessage("分析完成。");
  } catch (error) {
    setMessage(error.message || "分析失败，请稍后重试。", true);
  } finally {
    isAnalyzing = false;
    loading.hidden = true;
    render();
  }
}

function renderResult(data) {
  resultGrid.innerHTML = resultSections.map(([key, title]) => {
    const items = Array.isArray(data[key]) ? data[key] : [];
    const list = items.length ? items : ["这部分信息不足，建议补充更多包含文字或生活动态的截图。"];
    return `
      <article class="result-card">
        <h3>${escapeHtml(title)}</h3>
        <ul>
          ${list.map((item) => `<li>${escapeHtml(String(item))}</li>`).join("")}
        </ul>
      </article>
    `;
  }).join("");
  result.hidden = false;
}

function setMessage(text, isError = false) {
  message.textContent = text;
  message.classList.toggle("is-error", isError);
}

function clearMessage() {
  message.textContent = "";
  message.classList.remove("is-error");
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function getHttpErrorMessage(status, responseText) {
  if (status === 404) {
    return "线上 API 未部署成功，请确认 Vercel 项目包含 /api/analyze。";
  }
  if (status === 413) {
    return "上传图片总体积过大，请减少图片数量或压缩后再试。";
  }
  if (responseText && responseText.length < 160) {
    return responseText;
  }
  return "分析失败，请稍后重试。";
}

async function compressImage(file) {
  const image = await loadImage(file);
  const scale = Math.min(1, COMPRESS_MAX_EDGE / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  URL.revokeObjectURL(image.src);

  let quality = COMPRESS_START_QUALITY;
  let blob = await canvasToBlob(canvas, quality);
  while (blob.size > COMPRESS_TARGET_SIZE && quality > COMPRESS_MIN_QUALITY) {
    quality = Math.max(COMPRESS_MIN_QUALITY, quality - 0.08);
    blob = await canvasToBlob(canvas, quality);
  }

  return new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" });
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片读取失败，请换一张图片试试。"));
    image.src = URL.createObjectURL(file);
  });
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("图片压缩失败，请稍后重试。"));
      }
    }, "image/jpeg", quality);
  });
}

render();
