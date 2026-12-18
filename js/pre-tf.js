// TF.js bundles a regenerator polyfill that assigns a global; in strict mode
// that falls back to Function(...), which the Content-Security-Policy blocks.
// Declaring the global first lets the plain assignment succeed.
window.regeneratorRuntime = undefined;
