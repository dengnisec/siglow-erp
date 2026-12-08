import { useEffect, useState } from 'react'
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, Moon, Sun } from 'lucide-react'

type Location={id:'haining'|'milan';label:string;country:string;timezone:string;latitude:number;longitude:number}
type Weather={temperature:number;code:number;isDay:boolean;updatedAt:number}

const LOCATIONS:Location[]=[
 {id:'haining',label:'海宁',country:'中国',timezone:'Asia/Shanghai',latitude:30.53,longitude:120.68},
 {id:'milan',label:'米兰',country:'意大利',timezone:'Europe/Rome',latitude:45.46,longitude:9.19},
]
const CACHE_KEY='siglow_world_weather_v1'
const CACHE_MAX_AGE=2*60*60*1000
const OFFLINE_MODE=import.meta.env.VITE_OFFLINE==='1'

function readCache():Partial<Record<Location['id'],Weather>>{
 try{
  const parsed=JSON.parse(localStorage.getItem(CACHE_KEY)||'{}') as Partial<Record<Location['id'],Weather>>
  return Object.fromEntries(Object.entries(parsed).filter(([,value])=>value&&Date.now()-value.updatedAt<CACHE_MAX_AGE))
 }catch{return {}}
}

function weatherLabel(code:number){
 if(code===0)return '晴'
 if(code<=3)return '多云'
 if(code===45||code===48)return '有雾'
 if(code>=51&&code<=67)return '有雨'
 if(code>=71&&code<=77)return '有雪'
 if(code>=80&&code<=82)return '阵雨'
 if(code>=85&&code<=86)return '阵雪'
 if(code>=95)return '雷雨'
 return '天气变化'
}

function WeatherIcon({weather}:{weather:Weather|undefined}){
 if(!weather)return <Cloud size={18}/>
 const props={size:18,strokeWidth:1.8}
 if(weather.code===0)return weather.isDay?<Sun {...props}/>:<Moon {...props}/>
 if(weather.code===45||weather.code===48)return <CloudFog {...props}/>
 if(weather.code>=51&&weather.code<=82)return <CloudRain {...props}/>
 if(weather.code>=71&&weather.code<=86)return <CloudSnow {...props}/>
 if(weather.code>=95)return <CloudLightning {...props}/>
 return <Cloud {...props}/>
}

const timeFormatter=(timezone:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})

export default function WorldClockWeather(){
 const [now,setNow]=useState(()=>new Date())
 const [weather,setWeather]=useState<Partial<Record<Location['id'],Weather>>>(readCache)

 useEffect(()=>{
  const timer=window.setInterval(()=>setNow(new Date()),1000)
  return()=>window.clearInterval(timer)
 },[])

 useEffect(()=>{
  if(OFFLINE_MODE)return
  let active=true
  async function refresh(){
   const settled=await Promise.allSettled(LOCATIONS.map(async location=>{
    const query=new URLSearchParams({latitude:String(location.latitude),longitude:String(location.longitude),current:'temperature_2m,weather_code,is_day',timezone:location.timezone})
    const response=await fetch(`https://api.open-meteo.com/v1/forecast?${query}`)
    if(!response.ok)throw new Error(`weather ${response.status}`)
    const payload=await response.json() as {current?:{temperature_2m?:number;weather_code?:number;is_day?:number}}
    if(payload.current?.temperature_2m===undefined||payload.current.weather_code===undefined)throw new Error('weather payload incomplete')
    return [location.id,{temperature:payload.current.temperature_2m,code:payload.current.weather_code,isDay:payload.current.is_day===1,updatedAt:Date.now()}] as const
   }))
   if(!active)return
   setWeather(previous=>{
    const next={...previous}
    settled.forEach(result=>{if(result.status==='fulfilled')next[result.value[0]]=result.value[1]})
    localStorage.setItem(CACHE_KEY,JSON.stringify(next))
    return next
   })
  }
  void refresh()
  const timer=window.setInterval(()=>void refresh(),15*60*1000)
  return()=>{active=false;window.clearInterval(timer)}
 },[])

 return <div className="world-status" aria-label="中国与意大利时间及天气">
  {LOCATIONS.map(location=>{const current=weather[location.id];return <div className="world-status-card" key={location.id} title={`${location.country}${location.label} · ${current?weatherLabel(current.code):'天气暂不可用'}`}>
   <span className="world-weather-icon"><WeatherIcon weather={current}/></span>
   <span className="world-clock-copy"><small>{location.country} · {location.label}</small><b>{timeFormatter(location.timezone).format(now)}</b></span>
   <span className="world-weather-copy"><b>{current?`${Math.round(current.temperature)}°`:'--°'}</b><small>{current?weatherLabel(current.code):'天气暂不可用'}</small></span>
  </div>})}
 </div>
}
