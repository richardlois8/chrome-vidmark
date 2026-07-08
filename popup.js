const STORAGE_KEY = "vidmark_records";

// ---- Functions injected into the page context (must be self-contained) ----

function pageGetVideoInfo() {
  const video = document.querySelector("video");
  if (!video) return { found: false };
  return {
    found: true,
    currentTime: video.currentTime,
    duration: video.duration,
  };
}

function pageSeekVideo(timestamp) {
  return new Promise((resolve) => {
    const timeoutMs = 10000;
    const start = Date.now();

    function apply(video) {
      const doSeek = () => {
        try {
          video.currentTime = timestamp;
        } catch (e) {
          // ignore
        }
        resolve(true);
      };
      if (video.readyState >= 1) {
        doSeek();
      } else {
        video.addEventListener("loadedmetadata", doSeek, { once: true });
      }
    }

    function poll() {
      const video = document.querySelector("video");
      if (video) {
        apply(video);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(poll, 300);
    }

    poll();
  });
}

// ---- Popup logic ----

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function getRecords() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return data[STORAGE_KEY] || [];
}

async function saveRecords(records) {
  await chrome.storage.local.set({ [STORAGE_KEY]: records });
}

async function upsertRecord(record) {
  const records = await getRecords();
  const idx = records.findIndex((r) => r.url === record.url);
  if (idx >= 0) {
    records[idx] = record;
  } else {
    records.push(record);
  }
  await saveRecords(records);
}

async function deleteRecord(url) {
  const records = await getRecords();
  await saveRecords(records.filter((r) => r.url !== url));
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;

    function cleanup() {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
    }

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        settled = true;
        cleanup();
        resolve();
      }
    }

    const timer = setTimeout(() => {
      if (!settled) {
        cleanup();
        resolve();
      }
    }, timeoutMs);

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function resumeRecord(record) {
  const existing = await chrome.tabs.query({ url: record.url });
  let tab;

  if (existing.length > 0) {
    tab = existing[0];
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    tab = await chrome.tabs.create({ url: record.url });
    await waitForTabComplete(tab.id);
  }

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: pageSeekVideo,
    args: [record.currentTime],
  });
}

function renderWatchList(records) {
  const list = document.getElementById("watch-list");
  const emptyMsg = document.getElementById("empty-list");
  list.innerHTML = "";

  if (records.length === 0) {
    emptyMsg.classList.remove("hidden");
    return;
  }
  emptyMsg.classList.add("hidden");

  const sorted = [...records].sort((a, b) => b.savedAt - a.savedAt);

  for (const record of sorted) {
    const li = document.createElement("li");
    li.className = "watch-item";

    const favicon = document.createElement("img");
    favicon.className = "favicon";
    favicon.alt = "";
    if (record.favicon) favicon.src = record.favicon;

    const meta = document.createElement("div");
    meta.className = "watch-item-meta";

    const title = document.createElement("div");
    title.className = "watch-item-title";
    title.textContent = record.title;
    title.title = record.title;

    const progress = document.createElement("div");
    progress.className = "watch-item-progress";
    progress.textContent = `${formatTime(record.currentTime)} / ${formatTime(record.duration)}`;

    meta.appendChild(title);
    meta.appendChild(progress);

    const actions = document.createElement("div");
    actions.className = "watch-item-actions";

    const resumeBtn = document.createElement("button");
    resumeBtn.className = "icon-btn";
    resumeBtn.textContent = "Resume";
    resumeBtn.addEventListener("click", async () => {
      resumeBtn.disabled = true;
      resumeBtn.textContent = "…";
      try {
        await resumeRecord(record);
      } finally {
        resumeBtn.disabled = false;
        resumeBtn.textContent = "Resume";
      }
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "icon-btn delete";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", async () => {
      await deleteRecord(record.url);
      const updated = await getRecords();
      renderWatchList(updated);
    });

    actions.appendChild(resumeBtn);
    actions.appendChild(deleteBtn);

    li.appendChild(favicon);
    li.appendChild(meta);
    li.appendChild(actions);
    list.appendChild(li);
  }
}

async function initCurrentVideoSection(tab) {
  const loadingEl = document.getElementById("video-loading");
  const foundEl = document.getElementById("video-found");
  const notFoundEl = document.getElementById("video-not-found");

  let info;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: pageGetVideoInfo,
    });
    info = result && result.result;
  } catch (e) {
    info = { found: false };
  }

  loadingEl.classList.add("hidden");

  if (!info || !info.found) {
    notFoundEl.classList.remove("hidden");
    return;
  }

  foundEl.classList.remove("hidden");

  document.getElementById("video-favicon").src = tab.favIconUrl || "";
  document.getElementById("video-title").textContent = tab.title || tab.url;
  document.getElementById("video-title").title = tab.title || tab.url;
  document.getElementById("video-progress").textContent =
    `${formatTime(info.currentTime)} / ${formatTime(info.duration)}`;

  const saveBtn = document.getElementById("save-btn");
  const saveConfirm = document.getElementById("save-confirm");

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;

    let freshInfo = info;
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: pageGetVideoInfo,
      });
      if (result && result.result && result.result.found) {
        freshInfo = result.result;
      }
    } catch (e) {
      // fall back to initial info
    }

    const record = {
      title: tab.title || tab.url,
      url: tab.url,
      currentTime: freshInfo.currentTime,
      duration: freshInfo.duration,
      favicon: tab.favIconUrl || "",
      savedAt: Date.now(),
    };

    await upsertRecord(record);

    document.getElementById("video-progress").textContent =
      `${formatTime(record.currentTime)} / ${formatTime(record.duration)}`;

    saveConfirm.classList.remove("hidden");
    setTimeout(() => saveConfirm.classList.add("hidden"), 1500);

    saveBtn.disabled = false;

    const records = await getRecords();
    renderWatchList(records);
  });
}

async function init() {
  const tab = await getActiveTab();

  if (tab && tab.url && /^https?:/.test(tab.url)) {
    await initCurrentVideoSection(tab);
  } else {
    document.getElementById("video-loading").classList.add("hidden");
    document.getElementById("video-not-found").classList.remove("hidden");
  }

  const records = await getRecords();
  renderWatchList(records);
}

init();
