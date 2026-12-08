export default function Notice({text,kind='ok'}:{text:string;kind?:'ok'|'error'}){return text?<div className={`notice ${kind}`}>{text}</div>:null}
