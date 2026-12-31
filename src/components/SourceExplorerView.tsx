import { useEffect, useState } from 'react';
import { Check, Copy, Download, FileCode2, Loader2 } from 'lucide-react';
import type { DeliverableFile } from '../shared/types';

export function SourceExplorerView() {
  const [files, setFiles] = useState<DeliverableFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('package.json');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/deliverables')
      .then((res) => {
        if (!res.ok) throw new Error('Unable to load desktop project deliverables.');
        return res.json() as Promise<{ files: DeliverableFile[] }>;
      })
      .then((data) => {
        if (!active) return;
        setFiles(data.files);
        if (data.files.length > 0) setSelectedPath(data.files[0].path);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load files.');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const currentFile = files.find((f) => f.path === selectedPath) || files[0] || null;

  const handleCopy = async () => {
    if (!currentFile) return;
    try {
      await navigator.clipboard.writeText(currentFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleDownloadSingle = () => {
    if (!currentFile) return;
    const blob = new Blob([currentFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentFile.path.split('/').pop() || 'file.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="app-surface border p-12 flex items-center justify-center gap-2 text-sm text-[var(--ink-muted)]">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading desktop source deliverables...
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-[#FEF2F2] dark:bg-[#450A0A]/45 border border-[#FECACA] dark:border-[#7F1D1D] app-control p-6 text-sm text-[#B91C1C] dark:text-[#FCA5A5]">
        {error}
      </div>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink)]">
            Electron &amp; Docker Deliverables
          </h1>
          <p className="text-sm text-[var(--ink-muted)] mt-1">
            Complete standalone project source for <span className="font-mono text-[var(--ink-secondary)]">com.project.appmaker</span> ready to package into portable .exe, .dmg, and .AppImage binaries.
          </p>
        </div>

        <a
          href="/api/deliverables/download"
          download="project-appmaker-desktop-source.zip"
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium app-btn-primary transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          Download Desktop Project (.zip)
        </a>
      </div>

      <div className="app-surface border overflow-hidden grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)] min-h-[560px]">
        {/* File Tree */}
        <aside className="border-b lg:border-b-0 lg:border-r border-[var(--border-color)] bg-[var(--surface-subtle)] p-3 max-h-60 lg:max-h-none overflow-y-auto studio-scroll">
          <div className="px-2.5 py-1.5 text-xs font-medium text-[var(--ink-muted)]">
            Project Files ({files.length})
          </div>
          <nav className="mt-1 space-y-0.5" aria-label="Source files">
            {files.map((file) => {
              const active = currentFile?.path === file.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`w-full text-left px-2.5 py-2 app-control text-xs font-mono flex items-center gap-2 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--accent)] border border-[var(--accent-border)] font-medium'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)] border border-transparent'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  <span className="truncate">{file.path}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Code Viewer */}
        <div className="flex flex-col min-w-0">
          {currentFile && (
            <>
              <div className="px-5 py-3.5 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-sm font-medium text-[var(--ink)] truncate">
                    {currentFile.path}
                  </div>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    {currentFile.description}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-[#15803D] dark:text-[#4ADE80]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSingle}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Save File
                  </button>
                </div>
              </div>

              <pre className="flex-1 bg-[#0B1220] text-[#E2E8F0] p-5 text-xs font-mono leading-relaxed overflow-auto studio-scroll max-h-[600px]">
                <code>{currentFile.content}</code>
              </pre>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
