const status = document.querySelector("#status");
const workspace = document.querySelector("#workspace");
const items = document.querySelector("#items");
const detail = document.querySelector("#detail");
const playlistName = document.querySelector("#playlist-name");
const exportButton = document.querySelector("#export");

let model = null;
let selectedId = null;
let saveTimer = null;

function setStatus(message) {
  status.textContent = message;
}

function foreground(hex) {
  const raw = (hex || "#000000").replace("#", "");
  const value = Number.parseInt(raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#221c16" : "#fffaf3";
}

function selectedItem() {
  return model?.items.find((item) => item.id === selectedId) || null;
}

function payload() {
  return {
    playlistName: playlistName.value,
    items: model.items.map((item) => ({
      id: item.id,
      name: item.name,
      color: item.color,
      slides: item.slides?.map((slide) => ({
        id: slide.id,
        groupId: slide.groupId,
        label: slide.label,
        texts: slide.texts.map((text) => ({ id: text.id, text: text.text })),
      })),
    })),
  };
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      Sunday.updateModel(payload());
      setStatus("Edits are ready to export.");
    } catch (error) {
      setStatus(error.message);
    }
  }, 400);
}

function render() {
  workspace.hidden = !model;
  exportButton.disabled = !model;
  if (!model) return;
  if (document.activeElement !== playlistName) playlistName.value = model.playlistName;
  renderItems();
  renderDetail();
}

function renderItems() {
  items.replaceChildren();
  for (const [index, item] of model.items.entries()) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = `item ${item.kind}${item.id === selectedId ? " selected" : ""}`;
    button.dataset.id = item.id;
    if (item.kind === "header") {
      button.style.background = item.color;
      button.style.color = foreground(item.color);
    }
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = item.name || "Untitled";
    button.append(name);
    if (item.kind === "document") {
      const note = document.createElement("small");
      note.textContent = item.missing ? "Missing song file" : `${item.slides.length} slides · ${item.fileName}`;
      button.append(note);
    }
    if (item.kind === "media") {
      const note = document.createElement("small");
      note.textContent = item.mediaName || "Video";
      button.append(note);
    }
    button.addEventListener("click", () => {
      selectedId = item.id;
      render();
    });
    const tools = document.createElement("div");
    tools.className = "inline-tools";
    tools.append(
      moveButton("Up", () => moveItem(index, -1)),
      moveButton("Down", () => moveItem(index, 1)),
      moveButton("Remove", () => removeItem(item)),
    );
    li.append(button, tools);
    items.append(li);
  }
}

function moveButton(label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = label === "Remove" ? "danger" : "ghost";
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

function moveItem(index, direction) {
  const next = index + direction;
  if (!model || next < 0 || next >= model.items.length) return;
  const [item] = model.items.splice(index, 1);
  model.items.splice(next, 0, item);
  render();
  scheduleSave();
}

function removeItem(item) {
  const kind = item.kind === "media" ? "video" : item.kind === "document" ? "song" : "section";
  if (!window.confirm(`Remove the ${kind} “${item.name || "Untitled"}” from this playlist?`)) return;
  model.items = model.items.filter((entry) => entry.id !== item.id);
  try {
    Sunday.updateModel(payload());
  } catch (error) {
    setStatus(error.message);
    return;
  }
  model = Sunday.getModel();
  if (!model.items.some((entry) => entry.id === selectedId)) selectedId = model.items[0]?.id || null;
  render();
  setStatus(`${item.name || "Item"} was removed. It will be left out of the church export.`);
}

function renderDetail() {
  const item = selectedItem();
  detail.replaceChildren();
  if (!item) {
    detail.innerHTML = "<h2>Rundown</h2><p class='hint'>Select a section, song, or video.</p>";
    return;
  }
  const title = document.createElement("h2");
  title.textContent = item.kind === "header" ? "Section" : item.kind === "media" ? "Video" : "Song";
  const name = document.createElement("input");
  name.type = "text";
  name.value = item.name;
  name.addEventListener("input", () => {
    item.name = name.value;
    const label = items.querySelector(`[data-id="${CSS.escape(item.id)}"] .name`);
    if (label) label.textContent = name.value || "Untitled";
    scheduleSave();
  });
  detail.append(title, name);

  if (item.kind === "header") {
    const color = document.createElement("input");
    color.type = "color";
    color.value = item.color;
    color.addEventListener("input", () => {
      item.color = color.value;
      renderItems();
      scheduleSave();
    });
    detail.append(color);
  }

  if (item.kind === "media") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Worship is usually a ProPresenter song file, not a lyric video. Remove this video, select the Worship section, and use Add song to choose a .pro6 file.";
    detail.append(hint);
  }

  if (item.kind === "document") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = item.fileName || "";
    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "Add slide";
    add.addEventListener("click", () => addSlide(item));
    detail.append(hint, add, renderSlides(item));
  }
}

function renderSlides(item) {
  const list = document.createElement("div");
  list.className = "slide-list";
  let lastGroup = null;
  item.slides.forEach((slide, index) => {
    if (slide.groupId !== lastGroup) {
      lastGroup = slide.groupId;
      const marker = document.createElement("p");
      marker.className = "section-label";
      marker.textContent = "Slides";
      list.append(marker);
    }
    list.append(renderSlide(item, slide, index));
  });
  return list;
}

function renderSlide(item, slide, index) {
  const card = document.createElement("article");
  card.className = "slide";
  const pictureInput = document.createElement("input");
  pictureInput.type = "file";
  pictureInput.hidden = true;
  pictureInput.accept = "image/jpeg,image/png,.jpg,.jpeg,.png";
  pictureInput.addEventListener("change", async () => {
    const file = pictureInput.files?.[0];
    pictureInput.value = "";
    if (file) await replaceSlidePicture(item, slide, file);
  });
  if (slide.mediaUrl && slide.mediaKind === "image") {
    const image = document.createElement("img");
    image.alt = slide.mediaName || slide.label || "Slide";
    image.src = slide.mediaUrl;
    image.title = "Change this picture";
    image.addEventListener("click", () => pictureInput.click());
    card.append(image);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "placeholder";
    placeholder.textContent = slide.mediaKind === "video" ? slide.mediaName || "Video" : slide.texts.length ? "Text" : "No picture";
    card.append(placeholder);
  }
  const body = document.createElement("div");
  if (slide.texts.length) {
    for (const text of slide.texts) {
      const area = document.createElement("textarea");
      area.value = text.text;
      area.addEventListener("input", () => {
        text.text = area.value;
        scheduleSave();
      });
      body.append(area);
      if (text.caps) {
        const note = document.createElement("p");
        note.className = "caps";
        note.textContent = "ProPresenter shows this box in all caps.";
        body.append(note);
      }
    }
  } else {
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = slide.label || "Picture slide";
    body.append(note);
  }
  const tools = document.createElement("div");
  tools.className = "slide-tools";
  const changePicture = document.createElement("label");
  changePicture.className = "file-button";
  changePicture.textContent = slide.mediaKind === "image" ? "Change picture" : "Add picture";
  changePicture.append(pictureInput);
  tools.append(
    changePicture,
    moveButton("Up", () => moveSlide(item, index, -1)),
    moveButton("Down", () => moveSlide(item, index, 1)),
    moveButton("Remove", () => removeSlide(item, slide)),
  );
  body.append(tools);
  card.append(body);
  return card;
}

function moveSlide(item, index, direction) {
  const slides = item.slides;
  const target = index + direction;
  if (target < 0 || target >= slides.length) return;
  const slide = slides[index];
  const neighbor = slides[target];
  if (slide.groupId !== neighbor.groupId) slide.groupId = neighbor.groupId;
  else {
    slides.splice(index, 1);
    slides.splice(target, 0, slide);
  }
  renderDetail();
  scheduleSave();
}

async function openPlaylist(file) {
  setStatus("Opening playlist…");
  model = await Sunday.openFile(file);
  selectedId = model.items[0]?.id || null;
  render();
  const songs = model.items.filter((item) => item.kind === "document").length;
  const videos = model.items.filter((item) => item.kind === "media").length;
  setStatus(`${model.playlistName}: ${songs} songs, ${videos} videos.`);
}

async function addSong(file) {
  setStatus("Adding song…");
  const result = await Sunday.addSong(file, selectedId || "");
  model = result.model;
  selectedId = result.id;
  render();
  setStatus(`${file.name} was added. Remove the old lyric video if this song replaces it.`);
}

async function addVideo(file) {
  setStatus("Adding video…");
  const result = await Sunday.addMedia(file, selectedId || "");
  model = result.model;
  selectedId = model.items.at(-1)?.id || selectedId;
  render();
  setStatus(result.durationUnknown ? "Video added. Check its out point in ProPresenter if the length looks wrong." : "Video added.");
}

function addSlide(item) {
  const selectedSlide = item.slides.at(-1);
  model = Sunday.addSlide(item.id, selectedSlide?.id || "");
  render();
  setStatus("Slide added.");
}

async function replaceSlidePicture(item, slide, file) {
  setStatus("Updating the slide picture…");
  try {
    model = await Sunday.replaceSlidePicture(item.id, slide.id, file);
    selectedId = item.id;
    render();
    setStatus(`Picture updated on this slide only. Export when the slides look right.`);
  } catch (error) {
    setStatus(error.message);
  }
}

function removeSlide(item, slide) {
  if (item.slides.length < 2) {
    setStatus("Keep at least one slide in the song.");
    return;
  }
  model = Sunday.removeSlide(item.id, slide.id);
  render();
  setStatus("Slide removed.");
}

document.querySelector("#playlist-file").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  try {
    await openPlaylist(file);
  } catch (error) {
    setStatus(error.message);
  }
});

playlistName.addEventListener("input", () => {
  if (!model) return;
  model.playlistName = playlistName.value;
  scheduleSave();
});

document.querySelector("#add-header").addEventListener("click", () => {
  try {
    model = Sunday.addHeader({ name: "NEW SECTION", color: "#334155", afterId: selectedId || "" });
    selectedId = model.items.at(-1)?.id || selectedId;
    render();
    setStatus("Section added.");
  } catch (error) {
    setStatus(error.message);
  }
});

document.querySelector("#add-song").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) addSong(file).catch((error) => setStatus(error.message));
});

document.querySelector("#add-video").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) addVideo(file).catch((error) => setStatus(error.message));
});

exportButton.addEventListener("click", async () => {
  exportButton.disabled = true;
  setStatus("Saving the playlist. Edge or Chrome will ask where to put the file.");
  try {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      Sunday.updateModel(payload());
    }
    const result = await Sunday.exportBundle((done, total) => {
      setStatus(`Saving the playlist… ${done} of ${total} files.`);
    });
    if (result.canceled) setStatus("Export canceled. Your edits are still here.");
    else setStatus(`Saved ${result.name}. Take that file to church and import it in ProPresenter.`);
  } catch (error) {
    setStatus(error.message);
  } finally {
    exportButton.disabled = !model;
  }
});
