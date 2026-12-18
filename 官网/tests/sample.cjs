const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib')
const PAGE_COUNT=9,PAGE_W=595.28,PAGE_H=841.89,IMG_W=500,IMG_H=320
const TAGS=['ALPHA','BRAVO','CHARLIE','DELTA','ECHO','FOXTROT','GOLF','HOTEL','INDIA']
function mulberry32(a){
 return function(){
  a|=0;a=a+0x6D2B79F5|0
  let t=Math.imul(a^a>>>15,1|a)
  t=t+Math.imul(t^t>>>7,61|t)^t
  return ((t^t>>>14)>>>0)/4294967296
 }
}
function escapeText(s){return s.replace(/[\\()]/g,'\\$&')}
function pageLines(i,seed){
 const tag=TAGS[i%TAGS.length],marker=tag+'-'+String(i+1).padStart(2,'0')+'-'+seed.toString(16).toUpperCase().padStart(8,'0')
 return [
  'QTH Synthetic PDF Fixture',
  'Page '+(i+1)+' of '+PAGE_COUNT,
  'Unique marker: '+marker,
  'Deterministic text page for offline browser fixture coverage.',
  'Contains a seeded grayscale noise image in the lower region.',
 ]
}
function noiseBytes(seed){
 const rand=mulberry32(seed),buf=Buffer.alloc(IMG_W*IMG_H)
 for(let i=0;i<buf.length;i++)buf[i]=Math.floor(rand()*256)
 return buf
}
function generatePdf(filePath){
 const fontNo=3+PAGE_COUNT*3
 const bodies=new Map()
 bodies.set(1,Buffer.from('<< /Type /Catalog /Pages 2 0 R >>','latin1'))
 const kids=Array.from({length:PAGE_COUNT},(_,i)=>(3+i*3)+' 0 R').join(' ')
 bodies.set(2,Buffer.from('<< /Type /Pages /Kids ['+kids+'] /Count '+PAGE_COUNT+' >>','latin1'))
 for(let i=0;i<PAGE_COUNT;i++){
  const pageNo=3+i*3,contNo=pageNo+1,imgNo=pageNo+2
  const seed=(0x9E3779B1^Math.imul(i+1,0x85EBCA6B))>>>0
  const lines=pageLines(i,seed)
  let content='BT /F1 12 Tf 60 780 Td'
  lines.forEach((line,idx)=>{content+=(idx?' 0 -20 Td ':' ')+'('+escapeText(line)+') Tj'})
  content+=' ET\nq '+IMG_W+' 0 0 '+IMG_H+' 47.64 120 cm /Im0 Do Q\n'
  const contentBuf=Buffer.from(content,'latin1')
  const imgBuf=zlib.deflateSync(noiseBytes(seed),{level:6})
  bodies.set(pageNo,Buffer.from(
   '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+PAGE_W+' '+PAGE_H+'] '+
   '/Resources << /Font << /F1 '+fontNo+' 0 R >> /XObject << /Im0 '+imgNo+' 0 R >> >> '+
   '/Contents '+contNo+' 0 R >>','latin1'))
  bodies.set(contNo,Buffer.concat([
   Buffer.from('<< /Length '+contentBuf.length+' >>\nstream\n','latin1'),
   contentBuf,
   Buffer.from('\nendstream','latin1'),
  ]))
  bodies.set(imgNo,Buffer.concat([
   Buffer.from('<< /Type /XObject /Subtype /Image /Width '+IMG_W+' /Height '+IMG_H+
    ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length '+imgBuf.length+' >>\nstream\n','latin1'),
   imgBuf,
   Buffer.from('\nendstream','latin1'),
  ]))
 }
 bodies.set(fontNo,Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>','latin1'))
 const total=bodies.size,chunks=[],offsets=new Array(total+1)
 let pos=0
 const push=b=>{chunks.push(b);const at=pos;pos+=b.length;return at}
 push(Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n','latin1'))
 for(let n=1;n<=total;n++){
  offsets[n]=push(Buffer.from(n+' 0 obj\n','latin1'))
  push(bodies.get(n))
  push(Buffer.from('\nendobj\n','latin1'))
 }
 const xrefPos=pos
 let xref='xref\n0 '+(total+1)+'\n0000000000 65535 f \n'
 for(let n=1;n<=total;n++)xref+=String(offsets[n]).padStart(10,'0')+' 00000 n \n'
 xref+='trailer\n<< /Size '+(total+1)+' /Root 1 0 R >>\nstartxref\n'+xrefPos+'\n%%EOF\n'
 push(Buffer.from(xref,'latin1'))
 fs.mkdirSync(path.dirname(filePath),{recursive:true})
 fs.writeFileSync(filePath,Buffer.concat(chunks))
 return filePath
}
module.exports={generatePdf,PAGE_COUNT}
