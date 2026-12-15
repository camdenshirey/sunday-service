export function foreground(hex) {
  const raw = (hex || "#000000").replace("#", "");
  const value = Number.parseInt(raw.length === 3 ? raw.split("").map((part) => part + part).join("") : raw, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#221c16" : "#fffaf3";
}

export function payloadFrom(model) {
  return {
    playlistName: model.playlistName,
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
