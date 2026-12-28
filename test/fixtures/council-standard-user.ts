import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withGuestProfile} from '../../src/superagent/council-guest.ts';
import {copyCodexLogin} from '../../src/superagent/council-login.ts';

// Invoked by the non-admin Windows harness in its isolated local account.
const home=join(tmpdir(),randomUUID()),owner=join(home,'auth.json');
mkdirSync(home);
try{
  writeFileSync(owner,'original');
  writeFileSync(join(home,'config.toml'),'private');
  const proxy='http://proxy.invalid:8080';
  await withGuestProfile('codex',randomUUID(),{CODEX_HOME:home,Https_Proxy:proxy,SSL_CERT_FILE:join(home,'roots.pem')},async({env})=>{
    assert.equal(env.Https_Proxy,proxy);
    assert.equal(env.SSL_CERT_FILE,join(home,'roots.pem'));
    const guest=join(env.CODEX_HOME!,'auth.json');
    assert.equal(readFileSync(guest,'utf8'),'original');
    assert.equal(lstatSync(join(env.CODEX_HOME!,'config.toml'),{throwIfNoEntry:false}),undefined);
    // With Developer Mode, Codex follows the link before replacing the file.
    const target=lstatSync(guest).isSymbolicLink()?owner:guest;
    writeFileSync(target+'.new','refreshed');
    renameSync(target+'.new',target);
    return 'ok';
  });
  assert.equal(readFileSync(owner,'utf8'),'refreshed');
  // Exercise the non-symlink path even if the runner has Developer Mode enabled.
  for(const conflict of [false,true]){
    const guest=join(home,randomUUID());
    const finish=copyCodexLogin(owner,guest);
    writeFileSync(guest,conflict?'another-refresh':'new-guest');
    if(conflict)writeFileSync(owner,'new-owner');
    finish();
    assert.equal(readFileSync(owner,'utf8'),conflict?'new-owner':'new-guest');
  }
}finally{rmSync(home,{recursive:true,force:true});}
