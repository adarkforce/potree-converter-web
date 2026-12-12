/** Takes files dropped anywhere on the page, and marks the page while they hover. */
export function acceptDroppedFiles(onFiles: (files: File[]) => void): void {
  const page = document.documentElement;
  const hasFiles = (event: DragEvent) =>
    event.dataTransfer?.types.includes("Files") ?? false;
  window.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    page.classList.add("dropping");
  });
  window.addEventListener("dragleave", (event) => {
    if (event.relatedTarget === null) page.classList.remove("dropping");
  });
  window.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    page.classList.remove("dropping");
    onFiles([...(event.dataTransfer?.files ?? [])]);
  });
}
