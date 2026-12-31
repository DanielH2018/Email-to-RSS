// Main style exports file
// Combines all style components and re-exports them for easy imports

import { variables, lightModeTheme } from './variables';
import { layoutStyles } from './layout';
import { componentStyles } from './components';
import { utilityStyles } from './utilities';

// Combine all style components into a single CSS string
export const designSystem = `
  ${variables}
  ${lightModeTheme}
  ${layoutStyles}
  ${componentStyles}
  ${utilityStyles}
`;
