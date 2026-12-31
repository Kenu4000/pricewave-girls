// GET form navigation, independent of React. Keep the same URL-encoding
// semantics as a native GET submission (including empty and repeated fields).
export function buildSearchPath(action:string,fields:Iterable<[string,FormDataEntryValue]>,currentUrl:string):string {
  const url=new URL(action,currentUrl);
  const params=new URLSearchParams();
  for(const [key,value] of fields) {
    params.append(key,typeof value==="string"?value:value.name);
  }
  url.search=params.toString();
  return url.pathname+url.search;
}
