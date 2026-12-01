// Opt-in contract adapter for scripted, model-free verifier doubles only.
// A CLI argument carries the reservation snapshot; children do not inherit it.
const marker = JSON.parse(process.argv.pop());
if (!marker || !marker.fixtureMvpBinding) throw Error('Missing captured fixture MVP binding');
const binding = Object.freeze(marker.fixtureMvpBinding);
// fork() otherwise inherits this --require without its private binding argument.
const preloadIndex = process.execArgv.findIndex((arg, index) => arg === '--require' && process.execArgv[index + 1] === __filename);
if (preloadIndex >= 0) process.execArgv.splice(preloadIndex, 2);
const stringify = JSON.stringify;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function decorate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof value.candidate !== 'string' || typeof value.pass !== 'boolean'
      || !Array.isArray(value.findings) || own(value, 'mvpReview')
      || value.candidate !== binding.candidate) return value;
  const failures = value.findings;
  // A negative fixture must describe its simulated observation explicitly.
  if ((!value.pass || failures.length) && (!failures.length
      || failures.some(text => typeof text !== 'string' || !text.trim())
      || !Array.isArray(value.evidence) || !value.evidence.length
      || value.evidence.some(text => typeof text !== 'string' || !text.trim()))) {
    throw Error('Negative verifier fixture needs explicit findings and observation evidence');
  }
  return {...value, mvpReview: {version: 1, binding: {...binding}, findings: failures.map(summary => ({
    classification: 'BLOCKER', summary, basis: 'observed-defect', reference: summary,
    location: 'scripted model-free verifier observation', evidence: [...value.evidence],
  }))}};
}

// Decorating at serialization preserves nested assistant envelopes and deliberate
// prose/format faults. The original object and all legacy fields stay unchanged.
JSON.stringify = function(value, ...args) {
  return stringify.call(this, decorate(value), ...args);
};
