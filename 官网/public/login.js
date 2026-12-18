document.querySelector('form').onsubmit=async e=>{
  e.preventDefault()
  try{
    const r=await fetch('/api/login',{method:'POST',headers:{'X-Studio':'1','Content-Type':'application/json'},body:JSON.stringify({password:document.querySelector('input').value})})
    if(!r.ok)throw Error((await r.json()).error)
    location.replace('/admin')
  }catch(e){document.querySelector('p').textContent=e.message}
}
