import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteLink } from '../src/invite.js';

test('enlace de invitación: mismo formato que acepta la entrada', () => {
  assert.equal(
    inviteLink('https://questions.example', '/', 'ABCD-12'),
    'https://questions.example/#/join/ABCD-12',
  );
});

test('enlace de invitación: conserva origen, ruta base y puerto', () => {
  assert.equal(
    inviteLink('http://localhost:5173', '/', 'CAOS-42'),
    'http://localhost:5173/#/join/CAOS-42',
  );
  assert.equal(
    inviteLink('https://host.tld', '/preview/', 'RISA-9'),
    'https://host.tld/preview/#/join/RISA-9',
  );
});
