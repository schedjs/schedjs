const { spawn } = require('child_process');
const child = spawn('pi', ['--mode', 'rpc'], { shell: true });
let buf = '';
child.stdout.on('data', (d) => {
  buf += d.toString();
  const lines = buf.split('\n');
  buf = lines.pop() || '';
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      const j = JSON.parse(l);
      if (j.type === 'message' && j.message?.role === 'assistant') {
        const text = j.message.content?.map(c => c.text || '').join('') || '';
        console.log('ASSISTANT[' + (j.message.stopReason || 'stream') + ']:', text.slice(0, 200));
      }
    } catch {}
  }
});
child.stderr.on('data', (d) => process.stderr.write('ERR: ' + d.toString()));
setTimeout(() => {
  child.stdin.write(JSON.stringify({ id: 'req-1', type: 'prompt', message: 'Count tools whose name starts with mcp__. Reply just the number, nothing else.' }) + '\n');
}, 6000);
setTimeout(() => { child.kill(); process.exit(0); }, 90000);
