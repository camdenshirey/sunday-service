import { foreground } from "../editor.js";

export default function Rundown({ model, selectedId, onSelect, onRename, onMove, onRemove, onAddHeader, onAddSong, onAddVideo }) {
  return (
    <section className="rundown" aria-label="Service rundown">
      <div className="panel-head">
        <label htmlFor="playlist-name">Playlist</label>
        <input id="playlist-name" value={model.playlistName} onChange={(event) => onRename(event.target.value)} />
      </div>
      <ol id="items">
        {model.items.map((item, index) => (
          <li key={item.id}>
            <button
              type="button"
              className={`item ${item.kind}${item.id === selectedId ? " selected" : ""}`}
              style={item.kind === "header" ? { background: item.color, color: foreground(item.color) } : undefined}
              onClick={() => onSelect(item.id)}
            >
              <span className="name">{item.name || "Untitled"}</span>
              {item.kind === "document" && (
                <small>{item.missing ? "Missing song file" : `${item.slides.length} slides · ${item.fileName}`}</small>
              )}
              {item.kind === "media" && <small>{item.mediaName || "Video"}</small>}
            </button>
            <div className="inline-tools">
              <button type="button" className="ghost" onClick={() => onMove(index, -1)}>Up</button>
              <button type="button" className="ghost" onClick={() => onMove(index, 1)}>Down</button>
              <button type="button" className="danger" onClick={() => onRemove(item)}>Remove</button>
            </div>
          </li>
        ))}
      </ol>
      <div className="add-row">
        <button type="button" onClick={onAddHeader}>Add section</button>
        <label className="file-button">
          Add song
          <input
            type="file"
            accept=".pro6"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onAddSong(file);
            }}
          />
        </label>
        <label className="file-button">
          Add video
          <input
            type="file"
            accept="video/mp4,video/quicktime,.mp4,.mov,.m4v"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onAddVideo(file);
            }}
          />
        </label>
      </div>
    </section>
  );
}
