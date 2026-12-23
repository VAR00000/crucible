import assert from 'node:assert/strict';
import {test} from 'node:test';
import {copilotForegroundEnv,factoryUsesColor,tint} from '../src/platform/terminal-appearance.ts';

test('factory text is colored only when the user has a color-capable view',()=>{
  assert.equal(factoryUsesColor({},false),false);
  assert.equal(factoryUsesColor({},true),true);
  assert.equal(factoryUsesColor({NO_COLOR:'1'},true),false);
  assert.equal(factoryUsesColor({HERDR_FACTORY_COLOR:'never'},true),false);
  assert.equal(factoryUsesColor({HERDR_FACTORY_COLOR:'always'},false),true);
  assert.equal(tint('Tool OK','success',false),'Tool OK');
  assert.match(tint('Tool OK','success',true),/^\u001b\[92mTool OK\u001b\[0m$/);
});

test('native Copilot uses the existing PTY, retains settings and advertises color when appropriate',()=>{
  const inherited={TERM:'dumb',COPILOT_HOME:'C:/copilot',HERDR_FACTORY_COLOR:undefined};
  const ready=copilotForegroundEnv(inherited,true);
  assert.equal(ready.TERM,'xterm-256color');
  assert.equal(ready.COLORTERM,'truecolor');
  assert.equal(ready.FORCE_COLOR,'3');
  assert.equal(ready.CLICOLOR_FORCE,'1');
  assert.equal(ready.COPILOT_HOME,'C:/copilot');
  assert.equal(ready.COPILOT_ALLOW_ALL,'true');
  assert.equal(ready.COPILOT_MULTIPLEXER,'herdr');
  assert.equal(inherited.TERM,'dumb','Original process environment is unchanged');
  const piped=copilotForegroundEnv({},false);
  assert.equal(piped.FORCE_COLOR,undefined,'No extra ANSI in redirected invocations');
  const disabled=copilotForegroundEnv({NO_COLOR:'1',TERM:'dumb'},true);
  assert.equal(disabled.NO_COLOR,'1');
  assert.equal(disabled.FORCE_COLOR,undefined);
  assert.equal(disabled.TERM,'dumb');
  const explicit=copilotForegroundEnv({NO_COLOR:'1',HERDR_FACTORY_COLOR:'always'},false);
  assert.equal(explicit.NO_COLOR,undefined);
  assert.equal(explicit.FORCE_COLOR,'3');
  const optedOut=copilotForegroundEnv({HERDR_FACTORY_COLOR:'never',FORCE_COLOR:'3'},true);
  assert.equal(optedOut.NO_COLOR,'1');
  assert.equal(optedOut.FORCE_COLOR,undefined);
});
