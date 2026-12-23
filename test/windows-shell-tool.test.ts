import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {windowsShellTool} from '../src/checks/check-environment.ts';

test('npm lifecycle tool lookup follows cmd.exe, including NoDefaultCurrentDirectoryInExePath',{skip:process.platform!=='win32'},t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-shell-tool-')),cwd=join(root,'cwd'),bin=join(root,'bin');
 mkdirSync(cwd);mkdirSync(bin);
 writeFileSync(join(cwd,'hf-probe-tool.cmd'),'@echo cwd');writeFileSync(join(bin,'hf-probe-tool.cmd'),'@echo path');
 const previous=process.env.NoDefaultCurrentDirectoryInExePath;
 t.after(()=>{if(previous===undefined)delete process.env.NoDefaultCurrentDirectoryInExePath;else process.env.NoDefaultCurrentDirectoryInExePath=previous;});
 delete process.env.NoDefaultCurrentDirectoryInExePath;
 assert.equal(windowsShellTool(cwd,bin,'hf-probe-tool')?.toLowerCase(),join(cwd,'hf-probe-tool.cmd').toLowerCase(),'cmd.exe searches the working directory first');
 // Claude Code and hardened shells set this; cmd.exe then searches PATH only.
 process.env.NoDefaultCurrentDirectoryInExePath='1';
 assert.equal(windowsShellTool(cwd,bin,'hf-probe-tool')?.toLowerCase(),join(bin,'hf-probe-tool.cmd').toLowerCase());
 assert.equal(windowsShellTool(cwd,join(root,'empty'),'hf-probe-tool'),undefined,'a working-directory tool is not launched');
});
