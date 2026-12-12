// The console messages that say nothing about the app, for the tests that fail on any other error or warning:
// e2e/app/app.ts in Playwright's browsers, and e2e/safari/smoke.mjs in real Safari.

/**
 * Firefox warns once for each thread that the module uses the older instructions for C++ exceptions, which every
 * browser still runs. The newer ones would need Safari 18.4 and Chrome 137.
 */
export const ENGINE_WARNING =
  /WebAssembly exception handling 'try' instruction is deprecated/;

/**
 * Firefox names the scripts that Playwright runs in the page "debugger eval code", and Playwright's own code in Firefox is
 * at chrome://juggler/ (which, in a worker, reported a load that leaving the page cancelled): what they cause is not the app's.
 */
export const AUTOMATION_WARNING =
  /\{file: "(debugger eval code|chrome:\/\/juggler\/)[^"]*" line: \d+\}\]$/;

/**
 * WebKit's words for a load of the page's own module, of the converter's workers, or of potree-core's workers made
 * from a blob, that leaving the page cancels: a check that the same site cannot fail. Playwright's WebKit reports the
 * second as an error of the page.
 */
export const WEBKIT_CANCELLED =
  /^(Fetch API cannot load http:\/\/localhost:\d+\/assets\/points-[\w-]+\.wasm|Cannot load blob: ?h?ttp:\/\/localhost:\d+\/[\da-f-]{36}|Cannot load http:\/\/localhost:\d+\/wasm\/[\da-f]+\/[\w-]+\.js) due to access control checks\.?$/;

/** Messages of libraries, and of browsers without WebGPU (Chrome, then Firefox), that say nothing about the app. */
export const EXPECTED = [
  /^loaded node with 0 bytes/,
  /GPU stall due to ReadPixels/,
  // Firefox's compiler reports a value that potree-core's shaders pass on and do not use.
  /^THREE\.WebGLProgram: Program Info Log: WARNING: Output of vertex shader '\w+' not read by fragment shader\s*$/,
  /^No available adapters/,
  /WebGPU is disabled by blocklist/,
  ENGINE_WARNING,
  AUTOMATION_WARNING,
  WEBKIT_CANCELLED,
];

/**
 * Real Safari tolerates only these: it is the one run of Safari's own WebKit, so a load refused there (WEBKIT_CANCELLED)
 * or another engine's warning must still fail it.
 */
export const SAFARI_EXPECTED = [
  /^loaded node with 0 bytes/,
  /GPU stall due to ReadPixels/,
  /^No available adapters/,
];
