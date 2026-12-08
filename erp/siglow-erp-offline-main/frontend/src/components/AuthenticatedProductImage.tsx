import { useEffect, useState } from 'react'
import { ImageOff } from 'lucide-react'

export default function AuthenticatedProductImage({url,token,alt='',className='product-thumb'}:{url?:string;token:string;alt?:string;className?:string}){
 const [src,setSrc]=useState(''),[failed,setFailed]=useState(false)
 useEffect(()=>{setSrc('');setFailed(false);if(!url)return;const controller=new AbortController();let objectUrl='';fetch(url,{headers:{Authorization:`Token ${token}`},signal:controller.signal}).then(response=>{if(!response.ok)throw new Error('image');return response.blob()}).then(blob=>{objectUrl=URL.createObjectURL(blob);setSrc(objectUrl)}).catch(error=>{if(error.name!=='AbortError')setFailed(true)});return()=>{controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl)}},[url,token])
 if(!url||failed)return <span className={`${className} missing`}><ImageOff size={17}/></span>
 if(!src)return <span className={`${className} loading`}/>
 return <span className={className}><img src={src} alt={alt}/></span>
}
