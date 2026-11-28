'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {TerminalInputQueue,TERMINAL_INPUT_CHUNK,terminalInputError}=require('../src/terminal-input.ts');

test('large terminal pastes preserve bytes, Unicode, line endings and subsequent keystrokes',async()=>{
  const data='a'.repeat(TERMINAL_INPUT_CHUNK-1)+'🦊'+
    'b'.repeat(TERMINAL_INPUT_CHUNK-2)+'\r\n'+('zażółć 🐱\n'.repeat(160000));
  assert.ok(data.length>1024*1024);
  const chunks=[];
  const queue=new TerminalInputQueue(async text=>{
    assert.ok(text.length<=TERMINAL_INPUT_CHUNK);
    chunks.push(Buffer.from(text));
  });
  await Promise.all([queue.write(data),queue.write('after paste\r')]);
  assert.equal(Buffer.concat(chunks).toString(),data+'after paste\r');
  assert.ok(chunks.slice(0,-1).every(buf=>!buf.toString().endsWith('\r')),
    'CRLF stays in the same chunk (except for the final Enter keystroke)');
});

test('terminal paste waits for transport completion before sending the next chunk',async()=>{
  const sent=[];let release;
  const queue=new TerminalInputQueue(text=>{
    sent.push(text);
    return new Promise(resolve=>{release=resolve;});
  });
  const paste=queue.write('x'.repeat(TERMINAL_INPUT_CHUNK+1));
  const keyboard=queue.write('z');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,1);
  release();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent.map(text=>text.length),[TERMINAL_INPUT_CHUNK,1]);
  release();await paste;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent[2],'z');
  release();await keyboard;await queue.flush();
});

test('failed paste stops at the failed chunk and surfaces the error',async()=>{
  let calls=0;
  const queue=new TerminalInputQueue(async()=>{
    if(++calls===2)throw Error('Connection closed');
  });
  await assert.rejects(queue.write('x'.repeat(TERMINAL_INPUT_CHUNK*3)),/Connection closed/);
  await assert.rejects(queue.flush(),/Connection closed/);
  assert.equal(calls,2);
  await queue.write('retry');
  assert.equal(calls,3);
});

test('closing a terminal stops queued paste input',async()=>{
  let release;let calls=0;
  const queue=new TerminalInputQueue(()=>{
    calls++;return new Promise(resolve=>{release=resolve;});
  });
  const pending=queue.write('x'.repeat(TERMINAL_INPUT_CHUNK*2));
  await new Promise(resolve=>setImmediate(resolve));
  queue.close();release();
  await assert.rejects(pending,/session is closed/);
  assert.equal(calls,1);
});

test('terminal errors omit internal IPC prefixes',()=>{
  assert.equal(terminalInputError(Error("Error invoking remote method 'clipboard:read': Error: Clipboard unavailable")),
    'Clipboard unavailable');
  assert.equal(terminalInputError('Connection closed'),'Connection closed');
});
