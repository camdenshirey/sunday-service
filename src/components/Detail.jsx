export default function Detail({ item, onRename, onColor, onSlides, onAddSlide, onRemoveSlide, onReplacePicture }) {
  if (!item) {
    return (
      <section className="detail" aria-live="polite">
        <h2>Rundown</h2>
        <p className="hint">Select a section, song, or video.</p>
      </section>
    );
  }

  const title = item.kind === "header" ? "Section" : item.kind === "media" ? "Video" : "Song";

  return (
    <section className="detail" aria-live="polite">
      <h2>{title}</h2>
      <input type="text" value={item.name} onChange={(event) => onRename(event.target.value)} />
      {item.kind === "header" && (
        <input type="color" value={item.color} onChange={(event) => onColor(event.target.value)} />
      )}
      {item.kind === "media" && (
        <p className="hint">
          Worship is usually a ProPresenter song file, not a lyric video. Remove this video, select the Worship section, and use Add song to choose a .pro6 file.
        </p>
      )}
      {item.kind === "document" && (
        <>
          <p className="hint">{item.fileName || ""}</p>
          <button type="button" onClick={onAddSlide}>Add slide</button>
          <SlideList item={item} onSlides={onSlides} onRemoveSlide={onRemoveSlide} onReplacePicture={onReplacePicture} />
        </>
      )}
    </section>
  );
}

function SlideList({ item, onSlides, onRemoveSlide, onReplacePicture }) {
  let lastGroup = null;
  return (
    <div className="slide-list">
      {item.slides.map((slide, index) => {
        const showMarker = slide.groupId !== lastGroup;
        lastGroup = slide.groupId;
        return (
          <div key={slide.id}>
            {showMarker && <p className="section-label">Slides</p>}
            <SlideCard
              item={item}
              slide={slide}
              index={index}
              onSlides={onSlides}
              onRemoveSlide={onRemoveSlide}
              onReplacePicture={onReplacePicture}
            />
          </div>
        );
      })}
    </div>
  );
}

function SlideCard({ item, slide, index, onSlides, onRemoveSlide, onReplacePicture }) {
  function move(direction) {
    const slides = item.slides.slice();
    const target = index + direction;
    if (target < 0 || target >= slides.length) return;
    const current = slides[index];
    const neighbor = slides[target];
    if (current.groupId !== neighbor.groupId) {
      slides[index] = { ...current, groupId: neighbor.groupId };
    } else {
      slides.splice(index, 1);
      slides.splice(target, 0, current);
    }
    onSlides(slides);
  }

  function editText(textId, value) {
    onSlides(item.slides.map((entry) => (
      entry.id === slide.id
        ? { ...entry, texts: entry.texts.map((text) => (text.id === textId ? { ...text, text: value } : text)) }
        : entry
    )));
  }

  return (
    <article className="slide">
      {slide.mediaUrl && slide.mediaKind === "image" ? (
        <img
          alt={slide.mediaName || slide.label || "Slide"}
          src={slide.mediaUrl}
          title="Change this picture"
          onClick={() => document.getElementById(`picture-${slide.id}`)?.click()}
        />
      ) : (
        <div className="placeholder">
          {slide.mediaKind === "video" ? slide.mediaName || "Video" : slide.texts.length ? "Text" : "No picture"}
        </div>
      )}
      <div>
        {slide.texts.length ? slide.texts.map((text) => (
          <div key={text.id}>
            <textarea value={text.text} onChange={(event) => editText(text.id, event.target.value)} />
            {text.caps && <p className="caps">ProPresenter shows this box in all caps.</p>}
          </div>
        )) : (
          <p className="hint">{slide.label || "Picture slide"}</p>
        )}
        <div className="slide-tools">
          <label className="file-button">
            {slide.mediaKind === "image" ? "Change picture" : "Add picture"}
            <input
              id={`picture-${slide.id}`}
              type="file"
              hidden
              accept="image/jpeg,image/png,.jpg,.jpeg,.png"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onReplacePicture(slide, file);
              }}
            />
          </label>
          <button type="button" className="ghost" onClick={() => move(-1)}>Up</button>
          <button type="button" className="ghost" onClick={() => move(1)}>Down</button>
          <button type="button" className="danger" onClick={() => onRemoveSlide(slide)}>Remove</button>
        </div>
      </div>
    </article>
  );
}
