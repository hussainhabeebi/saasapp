// Native Forms keys (WhatsApp forms): Meta only takes the public key laid out exactly (header,
// 64-character lines, footer) — "(#100) Invalid parameter" otherwise — so however the secret was
// pasted it is rebuilt before it is sent, and the pair is checked before any setup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeFormsPublicPem, nativeFormsKeyProblem } from './worker.js';

const b64=buf=>btoa(String.fromCharCode(...new Uint8Array(buf)));
const pem=(label,buf)=>`-----BEGIN ${label}-----\n${b64(buf).match(/.{1,64}/g).join('\n')}\n-----END ${label}-----`;
async function pair(){
  const k=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['encrypt','decrypt']);
  return {pub:pem('PUBLIC KEY',await crypto.subtle.exportKey('spki',k.publicKey)),priv:pem('PRIVATE KEY',await crypto.subtle.exportKey('pkcs8',k.privateKey))};
}

test('the public key is rebuilt into the exact PEM layout, however it was pasted', async()=>{
  const {pub}=await pair();
  for(const v of [pub, pub.replace(/\n/g,''), pub.replace(/\n/g,' '), pub.replace(/\n/g,'\\n'), `"${pub}"`, pub.replace(/\n/g,'\r\n'), `  ${pub}\n\n`])
    assert.equal(nativeFormsPublicPem(v), pub);
  assert.equal(nativeFormsPublicPem(''), '');
});

test('the key pair is checked: matching, mismatched, swapped, old RSA format', async()=>{
  const a=await pair(),b=await pair();
  assert.equal(await nativeFormsKeyProblem({NATIVE_FORMS_PUBLIC_KEY_PEM:a.pub.replace(/\n/g,' '),NATIVE_FORMS_PRIVATE_KEY_PEM:a.priv.replace(/\n/g,'\\n')}), '');
  assert.match(await nativeFormsKeyProblem({NATIVE_FORMS_PUBLIC_KEY_PEM:b.pub,NATIVE_FORMS_PRIVATE_KEY_PEM:a.priv}), /not a pair/);
  assert.match(await nativeFormsKeyProblem({NATIVE_FORMS_PUBLIC_KEY_PEM:a.priv,NATIVE_FORMS_PRIVATE_KEY_PEM:a.priv}), /holds a private key/);
  assert.match(await nativeFormsKeyProblem({NATIVE_FORMS_PUBLIC_KEY_PEM:a.pub,NATIVE_FORMS_PRIVATE_KEY_PEM:'-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----'}), /BEGIN RSA PRIVATE KEY/);
  assert.match(await nativeFormsKeyProblem({NATIVE_FORMS_PUBLIC_KEY_PEM:'hello',NATIVE_FORMS_PRIVATE_KEY_PEM:a.priv}), /not a valid public key/);
  assert.equal(await nativeFormsKeyProblem({}), '', 'not set: reported as missing elsewhere');
});
