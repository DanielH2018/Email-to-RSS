// Main scripts exports file
// Combines and re-exports all JavaScript functionality

import { emailViewScripts, initScripts } from "./interactions";
import { clipboardScripts } from "./clipboard";
import { toastScripts } from "./toast";
import { httpErrorScripts } from "./httpErrors";

// Combine all scripts into a single JavaScript string
export const interactiveScripts = `
  ${toastScripts}
  ${httpErrorScripts}
  ${emailViewScripts}
  ${clipboardScripts}
  ${initScripts}
`;
