import { useEffect, useRef, useState } from "react";
import { Sunday } from "./engine.js";
import { payloadFrom } from "./editor.js";
import Detail from "./components/Detail.jsx";
import Rundown from "./components/Rundown.jsx";

export default function App() {
  const [model, setModel] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [status, setStatus] = useState("Choose the Sunday playlist to start.");
  const [exporting, setExporting] = useState(false);
  const saveTimer = useRef(null);
  const modelRef = useRef(null);

  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  useEffect(() => () => clearTimeout(saveTimer.current), []);

  function apply(next, message) {
    modelRef.current = next;
    setModel(next);
    if (message) setStatus(message);
    return next;
  }

  function scheduleSave(next) {
    modelRef.current = next;
    setModel(next);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      try {
        Sunday.updateModel(payloadFrom(next));
        setStatus("Edits are ready to export.");
      } catch (error) {
        setStatus(error.message);
      }
    }, 400);
  }

  function flushSave() {
    if (!saveTimer.current || !modelRef.current) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
    Sunday.updateModel(payloadFrom(modelRef.current));
  }

  async function openPlaylist(file) {
    setStatus("Opening playlist…");
    const next = await Sunday.openFile(file);
    apply(next);
    setSelectedId(next.items[0]?.id || null);
    const songs = next.items.filter((item) => item.kind === "document").length;
    const videos = next.items.filter((item) => item.kind === "media").length;
    setStatus(`${next.playlistName}: ${songs} songs, ${videos} videos.`);
  }

  function addHeader() {
    try {
      const next = Sunday.addHeader({ name: "NEW SECTION", color: "#334155", afterId: selectedId || "" });
      apply(next, "Section added.");
      setSelectedId(next.items.at(-1)?.id || selectedId);
    } catch (error) {
      setStatus(error.message);
    }
  }

  async function addSong(file) {
    setStatus("Adding song…");
    const result = await Sunday.addSong(file, selectedId || "");
    apply(result.model, `${file.name} was added. Remove the old lyric video if this song replaces it.`);
    setSelectedId(result.id);
  }

  async function addVideo(file) {
    setStatus("Adding video…");
    const result = await Sunday.addMedia(file, selectedId || "");
    apply(result.model, result.durationUnknown
      ? "Video added. Check its out point in ProPresenter if the length looks wrong."
      : "Video added.");
    setSelectedId(result.model.items.at(-1)?.id || selectedId);
  }

  function moveItem(index, direction) {
    const current = modelRef.current;
    const nextIndex = index + direction;
    if (!current || nextIndex < 0 || nextIndex >= current.items.length) return;
    const items = current.items.slice();
    const [item] = items.splice(index, 1);
    items.splice(nextIndex, 0, item);
    scheduleSave({ ...current, items });
  }

  function removeItem(item) {
    const kind = item.kind === "media" ? "video" : item.kind === "document" ? "song" : "section";
    if (!window.confirm(`Remove the ${kind} “${item.name || "Untitled"}” from this playlist?`)) return;
    const current = modelRef.current;
    const next = {
      ...current,
      items: current.items.filter((entry) => entry.id !== item.id),
    };
    try {
      const updated = Sunday.updateModel(payloadFrom(next));
      apply(updated, `${item.name || "Item"} was removed. It will be left out of the church export.`);
      if (!updated.items.some((entry) => entry.id === selectedId)) setSelectedId(updated.items[0]?.id || null);
    } catch (error) {
      setStatus(error.message);
    }
  }

  function patchItem(id, patch) {
    const current = modelRef.current;
    scheduleSave({
      ...current,
      items: current.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });
  }

  function patchSlides(id, slides) {
    patchItem(id, { slides });
  }

  function addSlide(item) {
    const selectedSlide = item.slides.at(-1);
    const next = Sunday.addSlide(item.id, selectedSlide?.id || "");
    apply(next, "Slide added.");
  }

  function removeSlide(item, slide) {
    if (item.slides.length < 2) {
      setStatus("Keep at least one slide in the song.");
      return;
    }
    apply(Sunday.removeSlide(item.id, slide.id), "Slide removed.");
  }

  async function replaceSlidePicture(item, slide, file) {
    setStatus("Updating the slide picture…");
    try {
      const next = await Sunday.replaceSlidePicture(item.id, slide.id, file);
      apply(next, "Picture updated on this slide only. Export when the slides look right.");
      setSelectedId(item.id);
    } catch (error) {
      setStatus(error.message);
    }
  }

  async function exportPlaylist() {
    setExporting(true);
    setStatus("Saving the playlist. Edge or Chrome will ask where to put the file.");
    try {
      flushSave();
      const result = await Sunday.exportBundle((done, total) => {
        setStatus(`Saving the playlist… ${done} of ${total} files.`);
      });
      if (result.canceled) setStatus("Export canceled. Your edits are still here.");
      else setStatus(`Saved ${result.name}. Take that file to church and import it in ProPresenter.`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setExporting(false);
    }
  }

  const selected = model?.items.find((item) => item.id === selectedId) || null;

  return (
    <>
      <header className="top">
        <div>
          <p className="eyebrow">ProPresenter 6</p>
          <h1>Sunday Service</h1>
        </div>
        <div className="top-actions">
          <p className="status">{status}</p>
          <button className="primary" type="button" disabled={!model || exporting} onClick={exportPlaylist}>
            Export for church
          </button>
        </div>
      </header>

      <form className="open-form" onSubmit={(event) => event.preventDefault()}>
        <p className="hint">
          Choose the <strong>.pro6plx</strong> playlist from your computer. Nothing here needs PowerShell.
        </p>
        <label className="file-button choose">
          Choose playlist
          <input
            type="file"
            accept=".pro6plx"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) openPlaylist(file).catch((error) => setStatus(error.message));
            }}
          />
        </label>
      </form>

      {model && (
        <main>
          <Rundown
            model={model}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onRename={(playlistName) => scheduleSave({ ...modelRef.current, playlistName })}
            onMove={moveItem}
            onRemove={removeItem}
            onAddHeader={addHeader}
            onAddSong={(file) => addSong(file).catch((error) => setStatus(error.message))}
            onAddVideo={(file) => addVideo(file).catch((error) => setStatus(error.message))}
          />
          <Detail
            item={selected}
            onRename={(name) => patchItem(selected.id, { name })}
            onColor={(color) => patchItem(selected.id, { color })}
            onSlides={(slides) => patchSlides(selected.id, slides)}
            onAddSlide={() => addSlide(selected)}
            onRemoveSlide={(slide) => removeSlide(selected, slide)}
            onReplacePicture={(slide, file) => replaceSlidePicture(selected, slide, file)}
          />
        </main>
      )}
    </>
  );
}
