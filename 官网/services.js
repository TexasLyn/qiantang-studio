// 所有服务端目标均由站点维护者配置，浏览器不能指定代理地址。
const env=process.env
function refuse(message){throw Object.assign(Error(message),{status:502})}
async function post(url,body,key,json=false){
  if(!url)refuse('服务器未配置此服务')
  const headers=key?{Authorization:'Bearer '+key}:{}
  if(json)headers['Content-Type']='application/json'
  try{
    const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(150000),headers,body})
    if(!response.ok)refuse('上游返回 HTTP '+response.status)
    return await response.json()
  }catch(e){if(e.status)throw e;refuse('上游超时或响应不可读，请检查接口')}
}
export async function gateway(path,body,readFile){
  if(path==='/api/ai'){
    const {messages}=JSON.parse(body)
    if(!env.MAGPIE_URL||!env.MAGPIE_MODEL)refuse('尚未配置 Magpie')
    const result=await post(env.MAGPIE_URL.replace(/\/+$/,'')+'/chat/completions',
      JSON.stringify({model:env.MAGPIE_MODEL,messages,temperature:0.15}),env.MAGPIE_KEY,true)
    const content=result.choices?.[0]?.message?.content
    if(!content)refuse('模型未返回正文')
    return {content}
  }
  const form=new FormData()
  if(path==='/api/lanzou'){
    const {key,name}=JSON.parse(body)
    form.append('file',new Blob([readFile(key)],{type:'application/pdf'}),name)
    const result=await post(env.LANZOU_UPLOAD_URL,form,env.LANZOU_KEY)
    if(!/^https:\/\/[^\s]+$/.test(result.url))refuse('上传服务没有返回分享链接')
    return {url:result.url,code:String(result.code||'')}
  }
  if(!env.WECHAT_ACCESS_TOKEN)refuse('尚未配置微信图片上传')
  const png=body[0]===137
  form.append('media',new Blob([body],{type:png?'image/png':'image/jpeg'}),png?'image.png':'image.jpg')
  const result=await post('https://api.weixin.qq.com/cgi-bin/media/uploadimg?access_token='+encodeURIComponent(env.WECHAT_ACCESS_TOKEN),form)
  if(!/^https?:\/\//.test(result.url))refuse('微信图片上传失败，错误码 '+(Number(result.errcode)||'未知'))
  return {url:result.url}
}
