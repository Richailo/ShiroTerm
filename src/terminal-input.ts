export const TERMINAL_INPUT_CHUNK=16*1024;

// Keep keyboard input and pasted text in order while the transport drains.
export class TerminalInputQueue {
  private tail:Promise<void>=Promise.resolve();
  private pending:Promise<void>=this.tail;
  private closed=false;
  private send:(data:string,paste:boolean)=>Promise<unknown>;
  constructor(send:(data:string,paste:boolean)=>Promise<unknown>){this.send=send;}

  write(data:string,paste=false):Promise<void>{
    const pending=this.tail.then(async()=>{
      for(let start=0;start<data.length;){
        if(this.closed)throw new Error('Terminal session is closed');
        let end=Math.min(start+TERMINAL_INPUT_CHUNK,data.length);
        // UTF-8 encoding happens for each chunk. Keep surrogate pairs intact,
        // and preserve CRLF for Telnet's newline conversion.
        if(end<data.length&&((data.charCodeAt(end-1)>=0xd800&&data.charCodeAt(end-1)<=0xdbff)
          ||(data[end-1]==='\r'&&data[end]==='\n')))end--;
        await this.send(data.slice(start,end),paste);
        start=end;
      }
    });
    this.pending=pending;
    this.tail=pending.catch(()=>{});
    return pending;
  }
  flush(){return this.pending;}
  close(){this.closed=true;}
}

export function terminalInputError(error:unknown){
  return (error instanceof Error?error.message:String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
}
