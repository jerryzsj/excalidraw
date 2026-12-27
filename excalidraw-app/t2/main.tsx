import { createRoot } from "react-dom/client";

const mount = document.getElementById("root")!;
const ownerDocument = mount.ownerDocument;
ownerDocument.defaultView!.EXCALIDRAW_ASSET_PATH = "/";

async function bootstrap() {
  // Font URLs are resolved as the editor modules load.
  const [{ default: ExcalidrawApp }, { Workspace }] = await Promise.all([
    import("../App"),
    import("./Workspace"),
  ]);
  createRoot(mount).render(<ExcalidrawApp workspace={Workspace} />);
}

void bootstrap();
