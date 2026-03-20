// Script to check CV templates status in localStorage
// Run this in browser console or as a Node script

console.log('=== CV Templates Status Check ===\n');

// For browser console use:
if (typeof window !== 'undefined' && window.localStorage) {
  const stored = localStorage.getItem('cv-templates');

  if (stored) {
    console.log('✓ Templates found in localStorage:');
    const templates = JSON.parse(stored);
    console.table(templates.map(t => ({
      ID: t.id,
      Name: t.name,
      Enabled: t.enabled ? '✓' : '✗'
    })));

    // Check for disabled templates
    const disabled = templates.filter(t => !t.enabled);
    if (disabled.length > 0) {
      console.warn(`\n⚠️  Found ${disabled.length} disabled template(s):`);
      disabled.forEach(t => console.log(`   - ${t.name} (${t.id})`));

      console.log('\n💡 To enable all templates, run:');
      console.log('   enableAllTemplates()');
    } else {
      console.log('\n✓ All templates are enabled!');
    }
  } else {
    console.log('ℹ️  No templates stored in localStorage (using defaults)');
  }
} else {
  console.log('This script should be run in browser console');
}

// Helper function to enable all templates
function enableAllTemplates() {
  if (typeof window === 'undefined' || !window.localStorage) {
    console.error('localStorage not available');
    return;
  }

  const stored = localStorage.getItem('cv-templates');
  if (stored) {
    const templates = JSON.parse(stored);
    const updated = templates.map(t => ({ ...t, enabled: true }));
    localStorage.setItem('cv-templates', JSON.stringify(updated));
    console.log('✓ All templates enabled! Refresh the page to see changes.');
  } else {
    console.log('No templates to update');
  }
}

// Helper function to reset templates
function resetTemplates() {
  if (typeof window === 'undefined' || !window.localStorage) {
    console.error('localStorage not available');
    return;
  }

  localStorage.removeItem('cv-templates');
  console.log('✓ Templates reset! Refresh the page to use defaults.');
}

// Make functions available globally
if (typeof window !== 'undefined') {
  window.enableAllTemplates = enableAllTemplates;
  window.resetTemplates = resetTemplates;

  console.log('\n📋 Available commands:');
  console.log('   enableAllTemplates() - Enable all CV templates');
  console.log('   resetTemplates()     - Reset to default settings');
}
