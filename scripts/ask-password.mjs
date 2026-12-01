/** Reads a password in a terminal, showing one star per character (so that the person sees that typing works). */
export function askPassword(question, input = process.stdin, output = process.stdout) {
  return new Promise((resolve, reject) => {
    let value = '';
    const end = () => {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
    };
    const onData = (chunk) => {
      // remove the terminal's control sequences (arrows, "pasted text" markers)
      const text = String(chunk).replace(/\x1b\[[0-9;]*[~A-Za-z]/g, '');
      for (const c of text) {
        if (c === '\r' || c === '\n') {
          end();
          return resolve(value);
        }
        if (c === '\x03') {
          end();
          return reject(new Error('cancelled'));
        }
        if (c === '\x7f' || c === '\b') {
          if (value) {
            value = value.slice(0, -1);
            output.write('\b \b');
          }
        } else if (c >= ' ') {
          value += c;
          output.write('*');
        }
      }
    };
    output.write(question);
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.on('data', onData);
    input.resume();
  });
}
