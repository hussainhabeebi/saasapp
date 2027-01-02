// Chats → Suggested replies: the AI's answer is parsed into reply chips; a ```json fence or a
// cut-off array must never show up as a chip (it showed as "[json]").
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chatsV2ParseSuggestions as parse} from './chats-v2.js';

test('suggested replies: fenced, cut-off and plain answers', ()=>{
  assert.deepEqual(parse('```json\n["Hi there", "Sure, we will check"]\n```'), ['Hi there', 'Sure, we will check']);
  assert.deepEqual(parse('```json\n["Hi there", "Sure, we wi'), ['Hi there']);
  assert.deepEqual(parse('[json]'), []);
  assert.deepEqual(parse('```json'), []);
  assert.deepEqual(parse('1. Hello\n2. Okay'), ['Hello', 'Okay']);
});
