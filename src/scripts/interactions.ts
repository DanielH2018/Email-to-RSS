// Interactive scripts for UI elements
// Handles toggles and other UI interactions

export const emailViewScripts = `
  // Toggle email view functions
  function showRendered() {
    document.getElementById('rendered-view').style.display = 'block';
    document.getElementById('raw-view').style.display = 'none';
    document.getElementById('rendered-button').classList.add('active');
    document.getElementById('raw-button').classList.remove('active');
  }
  
  function showRaw() {
    document.getElementById('rendered-view').style.display = 'none';
    document.getElementById('raw-view').style.display = 'block';
    document.getElementById('rendered-button').classList.remove('active');
    document.getElementById('raw-button').classList.add('active');
  }
`;

export const initScripts = `
  // Initialize all interactive elements
  function initInteractive() {
    setupCopyableElements(); // Initialize copyable elements
  }
  
  // Run setup when DOM is fully loaded
  document.addEventListener('DOMContentLoaded', initInteractive);
`; 