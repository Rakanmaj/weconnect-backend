import { isUtf8 } from 'node:buffer';
import yauzl from 'yauzl';
import { fail } from './errors.js';

export const sourceZipLimit = 10 * 1024 * 1024;
const expandedLimit = 25 * 1024 * 1024;
const secret = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:gsk_[a-z0-9]{30,}|gh[pousr]_[a-z0-9]{25,}|github_pat_[a-z0-9_]{20,}|sk-(?:proj-)?[a-z0-9_-]{30,})\b/i;

function openZip(buffer) {
  return new Promise((resolve,reject) => yauzl.fromBuffer(buffer,{
    lazyEntries:true,autoClose:false,strictFileNames:true,validateEntrySizes:true,
  },(error,zip) => error ? reject(error) : resolve(zip)));
}

function nextEntry(zip) {
  return new Promise((resolve,reject) => {
    function finish(error,entry) {
      zip.off('entry',onEntry);
      zip.off('end',onEnd);
      zip.off('error',onError);
      if (error) reject(error);
      else resolve(entry);
    }
    const onEntry=entry => finish(null,entry);
    const onEnd=() => finish(null,null);
    const onError=error => finish(error);
    zip.once('entry',onEntry);
    zip.once('end',onEnd);
    zip.once('error',onError);
    zip.readEntry();
  });
}

async function readEntry(zip,entry) {
  const stream=await new Promise((resolve,reject) => zip.openReadStream(entry,(error,value) => error?reject(error):resolve(value)));
  const chunks=[];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function readSourceZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > sourceZipLimit) fail(400,'Choose a source ZIP no larger than 10 MB.');
  let archive;
  try {
    archive=await openZip(buffer);
    archive.on('error',()=>{});
    if (archive.entryCount>700) fail(400,'Keep the source ZIP under 700 entries. Leave out generated folders and dependencies.');
    const files=[];
    const paths=new Set();
    let expanded=0;
    for (let entry=await nextEntry(archive);entry;entry=await nextEntry(archive)) {
      const path=entry.fileName.replace(/\/$/,'');
      const parts=path.toLowerCase().split('/');
      if (!path || path.length>240 || /[\\:\u0000-\u001f\u007f]/.test(path) || parts.some(part=>!part||part==='.'||part==='..')) {
        fail(400,'The ZIP contains an invalid source path.');
      }
      const type=(entry.externalFileAttributes>>>16)&0o170000;
      if (type!==0 && type!==0o100000 && type!==0o040000) fail(400,'The source ZIP must contain regular files and folders.');
      if (parts.some(part=>['.git','node_modules'].includes(part)) ||
          parts.some((part,index)=>part==='.github'&&['actions','workflows'].includes(parts[index+1]))) {
        fail(400,'Leave Git metadata, dependencies and GitHub workflows out of the source ZIP.');
      }
      if (entry.fileName.endsWith('/')) continue;
      const name=parts.at(-1);
      if ((name.startsWith('.env')&&!['.env.example','.env.sample','.env.template'].includes(name)) ||
          /^\.(?:npmrc|pypirc|netrc|ssh|dockerconfigjson)$/.test(name) ||
          /\.(?:pem|key|p12|pfx|jks)$/.test(name)) fail(400,'Remove private configuration and key files before publishing.');
      if (paths.has(path.toLowerCase())) fail(400,'The ZIP contains duplicate paths.');
      paths.add(path.toLowerCase());
      expanded+=entry.uncompressedSize;
      if (expanded>expandedLimit || files.length>=500) fail(400,'Publish up to 500 source files and 25 MB of extracted content.');
      const content=await readEntry(archive,entry);
      const text=isUtf8(content)&&!content.includes(0)?content.toString('utf8'):null;
      if (text!==null && secret.test(text)) fail(400,'Remove embedded API keys or private keys before publishing.');
      files.push({path,content,text});
    }
    if (!files.length) fail(400,'The source ZIP is empty.');
    if (files.filter(file=>file.text===null).length>35) fail(400,'Publish up to 35 binary files per source ZIP.');
    if (files.some(({path})=>path.toLowerCase().split('/').slice(0,-1).some((_,i)=>paths.has(path.toLowerCase().split('/').slice(0,i+1).join('/'))))) {
      fail(400,'A source path conflicts with a folder in the ZIP.');
    }
    return files;
  } catch (error) {
    if (error.status) throw error;
    fail(400,'Unable to read this ZIP archive.');
  } finally {
    archive?.close();
  }
}
