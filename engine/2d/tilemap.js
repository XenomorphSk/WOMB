/**
 * Tilemap (grid of tile ids, 0 = empty).
 *   const map = Tilemap.fromStrings(['#....#', '######'], { '#': 1, '.': 0 }, 16);
 *   map.tileset = sheet; // SpriteSheet; tile id N draws frame N-1. Or map.colors = { 1: '#556' }
 *   map.solid = id => id === 1;
 *   map.draw(ctx, renderer.view())
 * Also reads Tiled JSON (.tmj): Tilemap.fromTiled(json, sheet, 'Layer name').
 */
export class Tilemap {
  constructor(cols, rows, tileSize = 16) {
    this.cols = cols; this.rows = rows; this.tileSize = tileSize;
    this.data = new Uint16Array(cols * rows);
    this.tileset = null; this.colors = { 1: '#4a4560' }; this.solid = id => id > 0; this.z = -10;
    this.x = 0; this.y = 0; this.markers = [];
  }
  static fromStrings(lines, legend, tileSize = 16) {
    const rows = lines.length, cols = Math.max(...lines.map(l => l.length));
    const m = new Tilemap(cols, rows, tileSize);
    lines.forEach((line, y) => [...line].forEach((ch, x) => {
      const v = legend[ch];
      if (typeof v === 'number') m.set(x, y, v);
      else if (v !== undefined) m.markers.push({ type: v, char: ch, x: x * tileSize + tileSize / 2, y: y * tileSize + tileSize / 2, cx: x, cy: y });
    }));
    return m;
  }
  static fromTiled(json, tileset, layerName) {
    const layer = json.layers.find(l => l.type === 'tilelayer' && (!layerName || l.name === layerName));
    const m = new Tilemap(layer.width, layer.height, json.tilewidth);
    layer.data.forEach((v, i) => (m.data[i] = v)); m.tileset = tileset;
    for (const ol of json.layers.filter(l => l.type === 'objectgroup')) for (const o of ol.objects) m.markers.push({ type: o.type || o.class || o.name, ...o });
    return m;
  }
  inBounds(cx, cy) { return cx >= 0 && cy >= 0 && cx < this.cols && cy < this.rows; }
  get(cx, cy) { return this.inBounds(cx, cy) ? this.data[cy * this.cols + cx] : 0; }
  set(cx, cy, id) { if (this.inBounds(cx, cy)) this.data[cy * this.cols + cx] = id; }
  get width() { return this.cols * this.tileSize; }
  get height() { return this.rows * this.tileSize; }
  worldToCell(x, y) { return { cx: Math.floor((x - this.x) / this.tileSize), cy: Math.floor((y - this.y) / this.tileSize) }; }
  isSolidAt(x, y) { const { cx, cy } = this.worldToCell(x, y); return this.solid(this.get(cx, cy), cx, cy); }
  draw(ctx, view) {
    const ts = this.tileSize;
    const x0 = view ? Math.max(0, Math.floor((view.x - this.x) / ts)) : 0, y0 = view ? Math.max(0, Math.floor((view.y - this.y) / ts)) : 0;
    const x1 = view ? Math.min(this.cols, Math.ceil((view.x + view.w - this.x) / ts) + 1) : this.cols;
    const y1 = view ? Math.min(this.rows, Math.ceil((view.y + view.h - this.y) / ts) + 1) : this.rows;
    for (let cy = y0; cy < y1; cy++) for (let cx = x0; cx < x1; cx++) {
      const id = this.data[cy * this.cols + cx]; if (!id) continue;
      const px = this.x + cx * ts, py = this.y + cy * ts;
      if (this.tileset) { const f = this.tileset.frame(id - 1); if (f) ctx.drawImage(this.tileset.image, f.x, f.y, f.w, f.h, px, py, ts, ts); }
      else if (this.drawTile) this.drawTile(ctx, id, px, py, ts, cx, cy);
      else { ctx.fillStyle = this.colors[id] || '#888'; ctx.fillRect(px, py, ts, ts); }
    }
  }
}
