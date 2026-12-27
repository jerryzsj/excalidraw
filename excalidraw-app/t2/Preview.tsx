import { useEffect, useRef, useState } from "react";
import { exportScene, getNonDeletedElements } from "@excalidraw/excalidraw";

import type { Version } from "./session";

export function Preview({ version }: { version: Version }) {
  const holder = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const { snapshot } = version;
  useEffect(() => {
    const node = holder.current!;
    const doc = node.ownerDocument;
    const win = doc.defaultView!;
    let current = true;
    if (snapshot.elements.length) {
      void exportScene({
        type: "canvas",
        data: {
          elements: getNonDeletedElements(snapshot.elements),
          files: snapshot.files,
        },
        config: {
          canvasBackgroundColor: snapshot.viewBackgroundColor,
          maxWidthOrHeight: 2048,
          padding: 24,
          environment: {
            document: doc,
            createImage: () => new win.Image(),
            createCanvas: () => doc.createElement("canvas"),
            createPath: (path) => new win.Path2D(path),
          },
        },
      })
        .then((canvas) => {
          if (current) {
            node.replaceChildren(canvas);
          }
        })
        .catch(() => {
          if (current) {
            setError(true);
          }
        });
    }
    return () => {
      current = false;
    };
  }, [snapshot]);
  return (
    <section
      className="t2-preview"
      aria-label="只读预览"
      style={{ backgroundColor: snapshot.viewBackgroundColor }}
    >
      <div ref={holder}>
        {error
          ? "快照渲染失败"
          : snapshot.elements.length
          ? "正在渲染快照…"
          : "空白画布"}
      </div>
      <aside>
        <strong>
          {version.label} · {version.branch} · 只读
        </strong>
        <span>{snapshot.elements.length} 个元素</span>
        {version.notes.map((note, i) => (
          <p key={i}>{note}</p>
        ))}
        {snapshot.elements.some(
          (el) => el.type === "iframe" || el.type === "embeddable",
        ) && <p>仅预览白板底图，网页合成尚未接入。</p>}
      </aside>
    </section>
  );
}
