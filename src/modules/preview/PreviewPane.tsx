import { Button } from "@/components/ui/button";
import { MarkdownCode } from "@/components/ai-elements/markdown-code";
import {
  Alert02Icon,
  ArrowReloadHorizontalIcon,
  File01Icon,
  Globe02Icon,
  LinkSquare02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import { math } from "@streamdown/math";
import { Streamdown } from "streamdown";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  PreviewAddressBar,
  type PreviewAddressBarHandle,
} from "./PreviewAddressBar";
import { basename, filePreviewKind } from "./filePreview";

export type PreviewPaneHandle = {
  reload: () => void;
  focusAddressBar: () => void;
  getUrl: () => string;
};

type Props = {
  url: string;
  filePath?: string;
  visible: boolean;
  onUrlChange: (url: string) => void;
};

export const PreviewPane = forwardRef<PreviewPaneHandle, Props>(
  function PreviewPane({ url, filePath, visible, onUrlChange }, ref) {
    // `nonce` is part of the iframe `key`. Bumping it remounts the iframe,
    // which is the only reliable cross-origin reload (calling
    // contentWindow.location.reload() throws on cross-origin frames).
    const [nonce, setNonce] = useState(0);
    const addressRef = useRef<PreviewAddressBarHandle>(null);

    useImperativeHandle(
      ref,
      () => ({
        reload: () => setNonce((n) => n + 1),
        focusAddressBar: () => addressRef.current?.focus(),
        getUrl: () => filePath ?? url,
      }),
      [filePath, url],
    );

    const showXfoHint = !filePath && url ? !isLocalUrl(url) : false;

    return (
      <div
        className="flex h-full w-full flex-col overflow-hidden rounded-md border border-border/60 bg-background"
        style={{
          visibility: visible ? "visible" : "hidden",
          pointerEvents: visible ? "auto" : "none",
        }}
      >
        {filePath ? (
          <FilePreviewToolbar
            path={filePath}
            onReload={() => setNonce((n) => n + 1)}
          />
        ) : (
          <PreviewAddressBar
            ref={addressRef}
            url={url}
            onSubmit={onUrlChange}
            onReload={() => setNonce((n) => n + 1)}
          />
        )}
        {showXfoHint ? (
          <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border/60 bg-amber-500/8 px-3 text-[11px] text-amber-600 dark:text-amber-400">
            <HugeiconsIcon
              icon={Alert02Icon}
              size={12}
              strokeWidth={1.75}
              className="shrink-0"
            />
            <span className="truncate">
              Many public sites refuse to embed (X-Frame-Options). If the page
              is blank, open it externally.
            </span>
          </div>
        ) : null}
        <div
          className={
            filePath || url
              ? "relative min-h-0 flex-1 bg-white"
              : "relative min-h-0 flex-1 bg-background"
          }
        >
          {filePath ? (
            <FilePreviewBody path={filePath} nonce={nonce} />
          ) : url ? (
            <iframe
              key={`${url}#${nonce}`}
              src={url}
              title="Preview"
              className="h-full w-full border-0"
              allow="clipboard-read; clipboard-write; fullscreen"
            />
          ) : (
            <EmptyState />
          )}
        </div>
      </div>
    );
  },
);

type ReadResult =
  | { kind: "text"; content: string; size: number }
  | { kind: "binary"; size: number }
  | { kind: "toolarge"; size: number; limit: number };

type PreviewReadResult =
  | {
      kind: "data";
      data_base64: string;
      media_type: string;
      size: number;
    }
  | { kind: "toolarge"; size: number; limit: number };

type FilePreviewState =
  | { status: "loading" }
  | { status: "image"; dataUrl: string; size: number }
  | { status: "pdf"; dataUrl: string; size: number }
  | { status: "markdown"; content: string; size: number }
  | { status: "binary"; size: number }
  | { status: "toolarge"; size: number; limit: number }
  | { status: "unsupported" }
  | { status: "error"; message: string };

const streamdownPlugins = { math };
const streamdownComponents = { code: MarkdownCode };

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function FilePreviewToolbar({
  path,
  onReload,
}: {
  path: string;
  onReload: () => void;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 bg-card/40 px-1.5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onReload}
        title="Reload preview"
        className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <HugeiconsIcon
          icon={ArrowReloadHorizontalIcon}
          size={14}
          strokeWidth={1.75}
        />
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md bg-muted/50 px-2 py-1 text-xs">
        <HugeiconsIcon
          icon={File01Icon}
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <span className="truncate font-medium text-foreground">
          {basename(path)}
        </span>
        <span className="min-w-0 truncate text-muted-foreground" title={path}>
          {path}
        </span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => void openPath(path).catch(console.error)}
        title="Open externally"
        className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <HugeiconsIcon
          icon={LinkSquare02Icon}
          size={14}
          strokeWidth={1.75}
        />
      </Button>
    </div>
  );
}

function FilePreviewBody({ path, nonce }: { path: string; nonce: number }) {
  const [state, setState] = useState<FilePreviewState>({ status: "loading" });
  const kind = filePreviewKind(path);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    const load = async () => {
      try {
        if (!kind) {
          setState({ status: "unsupported" });
          return;
        }

        if (kind === "markdown") {
          const res = await invoke<ReadResult>("fs_read_file", { path });
          if (cancelled) return;
          if (res.kind === "text") {
            setState({
              status: "markdown",
              content: res.content,
              size: res.size,
            });
          } else if (res.kind === "toolarge") {
            setState({ status: "toolarge", size: res.size, limit: res.limit });
          } else {
            setState({ status: "binary", size: res.size });
          }
          return;
        }

        const res = await invoke<PreviewReadResult>("fs_read_preview_file", {
          path,
        });
        if (cancelled) return;
        if (res.kind === "toolarge") {
          setState({ status: "toolarge", size: res.size, limit: res.limit });
          return;
        }
        const dataUrl = `data:${res.media_type};base64,${res.data_base64}`;
        setState({
          status: kind,
          dataUrl,
          size: res.size,
        });
      } catch (e) {
        if (!cancelled) setState({ status: "error", message: String(e) });
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [kind, nonce, path]);

  if (state.status === "loading") {
    return <FilePreviewMessage title="Loading preview..." path={path} />;
  }
  if (state.status === "error") {
    return (
      <FilePreviewMessage
        title="Preview failed"
        path={path}
        detail={state.message}
      />
    );
  }
  if (state.status === "unsupported") {
    return (
      <FilePreviewMessage
        title="Preview not supported"
        path={path}
        detail="Open this file externally or use a file type Terax can render."
        action
      />
    );
  }
  if (state.status === "toolarge") {
    return (
      <FilePreviewMessage
        title="File too large to preview"
        path={path}
        detail={`${formatBytes(state.size)} exceeds the ${formatBytes(
          state.limit,
        )} preview limit.`}
        action
      />
    );
  }
  if (state.status === "binary") {
    return (
      <FilePreviewMessage
        title="Binary file"
        path={path}
        detail={`${formatBytes(state.size)} · preview not supported.`}
        action
      />
    );
  }
  if (state.status === "image") {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-auto bg-background p-4">
        <img
          src={state.dataUrl}
          alt={basename(path)}
          className="max-h-full max-w-full object-contain"
        />
      </div>
    );
  }
  if (state.status === "pdf") {
    return (
      <iframe
        src={state.dataUrl}
        title={basename(path)}
        className="h-full w-full border-0 bg-white"
      />
    );
  }

  return (
    <div className="h-full overflow-auto bg-background px-8 py-6">
      <div className="mx-auto max-w-4xl text-sm leading-6 text-foreground">
        <Streamdown
          className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
          plugins={streamdownPlugins}
          components={streamdownComponents}
        >
          {state.content}
        </Streamdown>
      </div>
    </div>
  );
}

function FilePreviewMessage({
  title,
  path,
  detail,
  action,
}: {
  title: string;
  path: string;
  detail?: string;
  action?: boolean;
}) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="flex size-12 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
        <HugeiconsIcon icon={File01Icon} size={20} strokeWidth={1.5} />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          {detail ?? basename(path)}
        </p>
      </div>
      {action ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void openPath(path).catch(console.error)}
        >
          Open externally
        </Button>
      ) : null}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex size-12 items-center justify-center rounded-2xl border border-border/60 bg-card text-muted-foreground">
        <HugeiconsIcon icon={Globe02Icon} size={20} strokeWidth={1.5} />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-foreground">
          Nothing to preview yet
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          Type a URL above, or open the{" "}
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">
            Ports
          </span>{" "}
          dropdown to jump straight to your running dev server. Public sites
          often block embedding — open them in your browser via the link icon
          if you see a blank page.
        </p>
      </div>
    </div>
  );
}

function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname;
    return (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "0.0.0.0" ||
      h === "[::1]" ||
      h.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}
