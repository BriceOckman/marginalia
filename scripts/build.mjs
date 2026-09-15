import * as esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'build');
const watch = process.argv.includes('--watch');

/** Resolve the installed pdfjs-dist package root. */
function pdfjsRoot() {
  return path.dirname(require.resolve('pdfjs-dist/package.json'));
}

async function copyStatic() {
  const pdfjs = pdfjsRoot();
  await mkdir(out, { recursive: true });
  await cp(path.join(root, 'src', 'index.html'), path.join(out, 'index.html'));
  await cp(path.join(root, 'src', 'styles.css'), path.join(out, 'styles.css'));
  // pdf.js ships an ESM worker; we run it as a module worker from the app://
  // origin. It must be the legacy build to match the legacy main bundle.
  await cp(path.join(pdfjs, 'legacy', 'build', 'pdf.worker.mjs'), path.join(out, 'pdf.worker.mjs'));
  // Character maps and standard fonts are needed for many real-world PDFs.
  await cp(path.join(pdfjs, 'cmaps'), path.join(out, 'cmaps'), { recursive: true });
  await cp(path.join(pdfjs, 'standard_fonts'), path.join(out, 'standard_fonts'), { recursive: true });
  // WASM decoders for JBIG2 / JPEG2000 images and colour management.
  await cp(path.join(pdfjs, 'wasm'), path.join(out, 'wasm'), { recursive: true });
}

const options = {
  entryPoints: [path.join(root, 'src', 'main.js')],
  bundle: true,
  format: 'esm',
  target: 'chrome130',
  platform: 'browser',
  outfile: path.join(out, 'renderer.js'),
  sourcemap: true,
  logLevel: 'info',
};

await rm(out, { recursive: true, force: true });
await copyStatic();

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[build] watching for changes…');
} else {
  await esbuild.build(options);
  console.log('[build] done ->', path.relative(root, out));
}
