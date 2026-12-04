'use strict';
const fs=require('node:fs');
const {configFromEnv}=require('./lib/config.cjs');
const {createService}=require('./app.cjs');
(async()=>{
  const config=configFromEnv();
  if(!process.env.TLS_CERT_FILE||!process.env.TLS_KEY_FILE)throw Error('Native TLS certificate and key paths are required');
  const tls={cert:fs.readFileSync(process.env.TLS_CERT_FILE),key:fs.readFileSync(process.env.TLS_KEY_FILE),minVersion:'TLSv1.2'};
  const service=await createService({config,tls});
  await new Promise((resolve,reject)=>{service.server.once('error',reject);service.server.listen(config.port,config.host,resolve);});
  console.log(JSON.stringify({event:'server_started',version:require('./package.json').version,port:config.port}));
  let stopping=false;
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{
    if(stopping)return;stopping=true;
    const deadline=setTimeout(()=>process.exit(1),15000);deadline.unref();
    await service.close();clearTimeout(deadline);process.exitCode=0;
  });
})().catch(error=>{console.error('ShiroTerm startup failed: '+error.message);process.exitCode=1;});
