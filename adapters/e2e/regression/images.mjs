import {readFileSync, writeFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import pixelmatch from 'pixelmatch';
import {PNG} from 'pngjs';

// Average each logical point's physical pixels without stretching either axis.
function matchScale(source, target) {
  const scale = source.width / target.width;
  if (scale <= 1 || !Number.isInteger(scale) || source.height !== target.height * scale) return source;
  const out = new PNG({width: target.width, height: target.height});
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
    for (let channel = 0; channel < 4; channel++) {
      let sum = 0;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        sum += source.data[((y * scale + dy) * source.width + x * scale + dx) * 4 + channel];
      }
      out.data[(y * out.width + x) * 4 + channel] = Math.round(sum / (scale * scale));
    }
  }
  return out;
}

export function compareImages(run, summary, output, limit = 0.01) {
  if (!Number.isFinite(limit) || limit < 0 || limit > 1) throw Error('Image difference limit must be between 0 and 1');
  const images = [];
  for (const row of summary.rows) {
    const sides = [summary.platform, 'device-' + summary.platform].map(target => {
      const result = run.results.find(r => r.selected && r.kind === 'test' && r.targetId === target && r.titlePath.join(' › ') === row.name);
      const shots = result?.attempts.at(-1)?.artifacts.filter(a => a.kind === 'screenshot') ?? [];
      // The mobile engine prefixes the label with its capture sequence (001-, 002-, ...).
      return new Map(shots.map(a => {
        const file = basename(a.path);
        const label = target === summary.platform ? file : file.replace(/^\d{3,}-/, '');
        return [label, join('results', a.path)];
      }));
    });
    const names = new Set(sides.flatMap(side => [...side.keys()]));
    if (!names.size) images.push({name: row.name, passed: false, error: 'No screenshots'});
    for (const label of names) {
      const [petasos, device] = sides.map(side => side.get(label));
      const image = {name: row.name, label, petasos, device, passed: false};
      images.push(image);
      if (!petasos || !device) {
        image.error = 'Missing screenshot';
        continue;
      }
      try {
        const [left, right] = [petasos, device].map(path => PNG.sync.read(readFileSync(join(output, path))));
        image.originalSizes = [left, right].map(png => [png.width, png.height]);
        const a = matchScale(left, right), b = matchScale(right, left);
        const {width, height} = a;
        if (width !== b.width || height !== b.height) {
          image.error = `Size mismatch: ${width}x${height} vs ${b.width}x${b.height}`;
          continue;
        }
        const diff = new PNG({width, height});
        const pixels = pixelmatch(a.data, b.data, diff.data, width, height, {threshold: 0.1});
        image.diff = 'diff-' + images.length + '-' + label;
        writeFileSync(join(output, image.diff), PNG.sync.write(diff));
        Object.assign(image, {width, height, pixels, ratio: pixels / (width * height)});
        image.passed = image.ratio <= limit;
      } catch (error) {
        image.error = error.message;
      }
    }
  }
  return {limit, images, passed: images.length > 0 && images.every(image => image.passed)};
}
