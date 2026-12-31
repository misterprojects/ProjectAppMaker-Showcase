import JSZip from 'jszip';
import type { ProjectInspection } from '../src/shared/types.ts';
import {
  inspectZipBytes,
  loadAndUnwrapZipData,
  normalizeSafeZipPath,
} from '../src/shared/zipInspector.ts';

export { normalizeSafeZipPath };

export async function loadAndUnwrapZip(zipBuffer: Buffer): Promise<{
  zip: JSZip;
  entries: { safePath: string; entry: JSZip.JSZipObject }[];
  unwrappedRootDir: string | null;
  totalUncompressedBytes: number;
}> {
  const result = await loadAndUnwrapZipData(zipBuffer);
  return {
    zip: result.zip,
    entries: result.entries,
    unwrappedRootDir: result.unwrappedRootDir,
    totalUncompressedBytes: result.totalUncompressedBytes,
  };
}

export function patchViteConfigForElectron(content: string): {
  patched: string;
  changed: boolean;
} {
  // Already has relative base configured
  if (/base\s*:\s*['"]\.\/['"]/.test(content)) {
    return { patched: content, changed: false };
  }

  // Replace existing absolute base: '/' or base: "..."
  if (/base\s*:\s*['"][^'"]*['"]/.test(content)) {
    return {
      patched: content.replace(/base\s*:\s*['"][^'"]*['"]/, "base: './'"),
      changed: true,
    };
  }

  // Inject base: './' inside defineConfig({ ... }) or returned object
  if (/defineConfig\s*\(\s*\([^)]*\)\s*=>\s*\{\s*return\s*\{/.test(content)) {
    return {
      patched: content.replace(
        /(defineConfig\s*\(\s*\([^)]*\)\s*=>\s*\{\s*return\s*\{)/,
        "$1\n    base: './',"
      ),
      changed: true,
    };
  }

  if (/defineConfig\s*\(\s*\{/.test(content)) {
    return {
      patched: content.replace(/(defineConfig\s*\(\s*\{)/, "$1\n  base: './',"),
      changed: true,
    };
  }

  // Fallback for plain export default { ... }
  if (/export\s+default\s*\{/.test(content)) {
    return {
      patched: content.replace(/(export\s+default\s*\{)/, "$1\n  base: './',"),
      changed: true,
    };
  }

  return { patched: content, changed: false };
}

export async function inspectProjectZip(
  zipBuffer: Buffer,
  originalFileName: string
): Promise<ProjectInspection> {
  const { inspection } = await inspectZipBytes(zipBuffer, originalFileName, zipBuffer.length);
  return inspection;
}

/**
 * Generates a realistic sample Google AI Studio Vite + React + TypeScript export ZIP
 * with a nested root directory so users can test end-to-end immediately.
 */
export async function createSampleAiStudioZip(): Promise<{ buffer: Buffer; fileName: string }> {
  const zip = new JSZip();
  const root = 'prompt-notes-studio/';

  zip.file(
    `${root}package.json`,
    JSON.stringify(
      {
        name: 'prompt-notes-studio',
        private: true,
        version: '1.0.0',
        type: 'module',
        scripts: {
          dev: 'vite',
          build: 'vite build',
          preview: 'vite preview',
        },
        dependencies: {
          react: '^19.0.0',
          'react-dom': '^19.0.0',
        },
        devDependencies: {
          '@vitejs/plugin-react': '^4.3.4',
          typescript: '^5.7.2',
          vite: '^6.0.0',
        },
      },
      null,
      2
    )
  );

  zip.file(
    `${root}vite.config.ts`,
    `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
`
  );

  zip.file(
    `${root}index.html`,
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Prompt Notes Studio</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`
  );

  zip.file(
    `${root}src/main.tsx`,
    `import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);
`
  );

  zip.file(
    `${root}src/App.tsx`,
    `import { useState } from 'react';

export default function App() {
  const [note, setNote] = useState('Draft your next product brief here.');

  return (
    <main style={{ maxWidth: 680, margin: '48px auto', padding: '0 24px', fontFamily: 'system-ui, sans-serif' }}>
      <h1>Prompt Notes Studio</h1>
      <p>Ready to run offline as a standalone desktop application.</p>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={8}
        style={{ width: '100%', padding: 12, borderRadius: 8, border: '1px solid #cbd5e1' }}
      />
    </main>
  );
}
`
  );

  zip.file(
    `${root}src/index.css`,
    `body { margin: 0; background: #f8fafc; color: #0f172a; }\n`
  );

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer, fileName: 'prompt-notes-studio.zip' };
}
