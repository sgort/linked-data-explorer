/** The OpenLayers map: draws what mapStyle.ts decides and reports hover and clicks. */
import 'ol/ol.css';

import Zoom from 'ol/control/Zoom';
import type Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { defaults as defaultInteractions } from 'ol/interaction/defaults';
import VectorLayer from 'ol/layer/Vector';
import OlMap from 'ol/Map';
import VectorSource from 'ol/source/Vector';
import Fill from 'ol/style/Fill';
import Stroke from 'ol/style/Stroke';
import Style from 'ol/style/Style';
import View from 'ol/View';

import type { MapView } from './app';
import type { Swatch } from './legend';
import { FILLS, look, STALE, type Tile } from './mapStyle';
import { type Boundaries, type Cell, RAMP } from './model';

/** Canvas patterns repeat in device pixels, so the tile is drawn at that scale. */
function pattern(tile: Tile): CanvasPattern {
  const scale = window.devicePixelRatio || 1;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.round(tile.size * scale);
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;
  context.scale(canvas.width / tile.size, canvas.height / tile.size);
  context.fillStyle = tile.background;
  context.fillRect(0, 0, tile.size, tile.size);
  context.strokeStyle = context.fillStyle = tile.color;
  context.lineWidth = tile.width;
  context.beginPath();
  for (const [x1, y1, x2, y2] of tile.lines) {
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
  }
  context.stroke();
  for (const [x, y] of tile.dots) {
    context.beginPath();
    context.arc(x, y, tile.width, 0, 2 * Math.PI);
    context.fill();
  }
  return context.createPattern(canvas, 'repeat') as CanvasPattern;
}

const patterns = new Map<Tile, CanvasPattern>();
function paint(fill: string | Tile): string | CanvasPattern {
  if (typeof fill === 'string') return fill;
  const made = patterns.get(fill) ?? pattern(fill);
  patterns.set(fill, made);
  return made;
}

export const swatch: Swatch = (state) => {
  const scale = window.devicePixelRatio || 1;
  const canvas = document.createElement('canvas');
  canvas.className = 'h-4 w-4 shrink-0';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = canvas.height = Math.round(16 * scale);
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;
  const stale = state === 'stale';
  context.fillStyle = paint(stale || state === 'scored' ? RAMP[1] : FILLS[state]);
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = stale ? STALE.stroke : '#94a3b8';
  context.lineWidth = (stale ? 4 : 2) * scale;
  if (stale) context.setLineDash((STALE.dash ?? []).map((n) => n * scale));
  context.strokeRect(0, 0, canvas.width, canvas.height);
  return canvas;
};

export function createMap(
  target: HTMLElement,
  boundaries: Boundaries,
  on: { select: (code: string) => void; hover: (code: string | null, at: number[]) => void }
): MapView {
  let cells = new Map<string, Cell>();
  let selected: string | null = null;
  let hovered: string | null = null;
  const codeOf = (feature: Feature) => String(feature.get('statcode')).toLowerCase();

  const source = new VectorSource({
    features: new GeoJSON().readFeatures(boundaries, { featureProjection: 'EPSG:3857' }),
  });
  const styleOf = (code: string): Style[] => {
    const { fill, stroke, width, dash, order } = look(cells.get(code) ?? { state: 'unknown' });
    const styles = [
      new Style({
        fill: new Fill({ color: paint(fill) }),
        stroke: new Stroke({ color: stroke, width, lineDash: dash ?? undefined }),
        zIndex: order,
      }),
    ];
    if (code === selected || code === hovered) {
      const [color, outline, zIndex] = code === selected ? ['#0f172a', 2.5, 4] : ['#475569', 2, 3];
      styles.push(
        new Style({
          stroke: new Stroke({ color: String(color), width: Number(outline) }),
          zIndex: Number(zIndex),
        })
      );
    }
    return styles;
  };
  const layer = new VectorLayer({
    source,
    style: (feature) => styleOf(codeOf(feature as Feature)),
    updateWhileInteracting: true,
  });

  const extent = source.getExtent() as number[];
  const view = new View({ extent, constrainOnlyCenter: true, maxZoom: 13 });
  const map = new OlMap({
    target,
    layers: [layer],
    view,
    controls: [new Zoom({ zoomInTipLabel: 'Inzoomen', zoomOutTipLabel: 'Uitzoomen' })],
    // The wheel scrolls the page until the map has the focus.
    interactions: defaultInteractions({ onFocusOnly: true }),
  });

  // Starting in the table view, the map has no size yet to fit the country into.
  let fitted = false;
  const fit = () => {
    const size = map.getSize();
    if (fitted || !size || !size[0] || !size[1]) return;
    view.fit(extent, { size, padding: [8, 8, 8, 8] });
    view.setMinZoom((view.getZoom() ?? 7) - 0.5);
    fitted = true;
  };
  map.on('change:size', fit);
  fit();

  const codeAt = (coordinate: number[]): string | null => {
    const [feature] = source.getFeaturesAtCoordinate(coordinate);
    return feature ? codeOf(feature) : null;
  };
  const hover = (code: string | null, at: number[]) => {
    if (code !== hovered) {
      hovered = code;
      target.classList.toggle('cursor-pointer', code !== null);
      layer.changed();
    }
    on.hover(code, at);
  };
  map.on('click', (event) => {
    const code = codeAt(event.coordinate);
    if (code) on.select(code);
  });
  map.on('pointermove', (event) => {
    if (!event.dragging) hover(codeAt(event.coordinate), event.pixel);
  });
  target.addEventListener('pointerleave', () => hover(null, [0, 0]));

  return {
    update(next, code) {
      cells = next;
      selected = code;
      layer.changed();
    },
    shown() {
      map.updateSize();
    },
  };
}
