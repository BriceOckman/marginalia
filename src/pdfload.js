/**
 * Options shared by every pdf.js load in the app.
 *
 * isEvalSupported:false is the switch behind CVE-2024-4367 (a crafted PDF
 * font reaching JS eval in the renderer). The pinned pdf.js is post-fix,
 * but the renderer holds the window.api bridge, so eval/scripting/XFA stay
 * off explicitly rather than by default-of-the-month.
 */
export const PDF_LOAD_OPTIONS = {
  isEvalSupported: false,
  enableScripting: false,
  enableXfa: false,
};
