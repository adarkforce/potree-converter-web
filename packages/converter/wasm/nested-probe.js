// Finds out whether the browser can start a worker from a worker (see src/support.ts).
// A file, not a blob: a page's content security policy may allow only its own files.
if (self.name === "outer") {
  const inner = new Worker(self.location.href, { name: "inner" });
  inner.onmessage = () => postMessage(true);
  inner.onerror = (event) => { event.preventDefault(); postMessage(false); };
} else {
  postMessage(true);
}
