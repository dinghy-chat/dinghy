/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { drawThumbnail, isImage } from "../../../packages/widget/src/compose.ts";
import { Icon } from "./icons.tsx";
import { t } from "./text.ts";

/** A file picked for the next reply. It goes when the operator presses Send. */
export interface StagedFile {
  id: string;
  file: File;
}

function Thumbnail({ file }: { file: File }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? drawThumbnail(canvas.current, file) : undefined), [file]);
  return <canvas ref={canvas} width={72} height={72} />;
}

/** Above the message box: the files the next reply sends, each with a button that removes it. */
export function StagedFiles({
  files,
  onRemove,
}: {
  files: StagedFile[];
  onRemove(id: string): void;
}) {
  if (files.length === 0) return null;
  return (
    <div className="staged-files">
      {files.map(({ id, file }) => {
        const remove = t("removeFile", { name: file.name });
        return (
          <div className="staged-file" key={id}>
            {isImage(file) ? <Thumbnail file={file} /> : <Icon name="clip" size={18} />}
            <span>{file.name}</span>
            <button
              type="button"
              className="icon-button"
              aria-label={remove}
              title={remove}
              onClick={() => onRemove(id)}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
