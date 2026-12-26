export function isPublicHttps(value){
  if(typeof value!=='string'||!/^https:\/\//i.test(value.trim()))return false
  try{
    const url=new URL(value.trim()),host=url.hostname.toLowerCase()
    if(url.username||url.password)return false
    if(['localhost','127.0.0.1','0.0.0.0','::1','[::1]'].includes(host)||host.endsWith('.local'))return false
    if(/^10\./.test(host)||/^192\.168\./.test(host)||/^172\.(1[6-9]|2\d|3[01])\./.test(host)||/^169\.254\./.test(host))return false
    return true
  }catch{return false}
}

export function resolvePublicBase(settings={}){
  const base=typeof settings?.publicAssetBase==='string'?settings.publicAssetBase.trim().replace(/\/+$/,''):''
  return isPublicHttps(base)?base:''
}
