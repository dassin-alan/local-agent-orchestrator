const {spawnSync}=require('node:child_process')
const {mkdtempSync, rmdirSync}=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')

// Trusted programs only. The payload supplies numbers, never executable text.
const jobs=new Map([
  ['python',[process.platform==='win32'?'python':'python3','-I','-B','-c',
    "import json,statistics,sys; print(json.dumps(dict(mean=statistics.mean(json.load(sys.stdin)))))"]],
  ['node',[process.execPath,'-e',
    "const v=JSON.parse(require('node:fs').readFileSync(0));console.log(JSON.stringify({sum:v.reduce((a,b)=>a+b,0)}))"]],
  ['validate',[process.execPath,'-e',
    "const v=JSON.parse(require('node:fs').readFileSync(0));console.log(JSON.stringify({valid:v.every(Number.isFinite)}))"]]
])
function execute(name,values,timeout) {
  if(!jobs.has(name)||!Array.isArray(values)||!values.length||values.length>10000||
     !values.every(x=>Number.isFinite(x)&&Math.abs(x)<1e100)||
     !Number.isInteger(timeout)||timeout<1||timeout>60)throw Error('Invalid local job')
  const [exe,...args]=jobs.get(name),cwd=mkdtempSync(join(tmpdir(),'analysis-'))
  try {
    const child=spawnSync(exe,args,{cwd,input:JSON.stringify(values),encoding:'utf8',
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot||''},
      windowsHide:true,timeout:timeout*1000,maxBuffer:16384})
    if(child.error||child.status!==0)throw Error('Worker failed or timed out')
    return JSON.parse(child.stdout)
  } finally {rmdirSync(cwd)}
}
if(require.main===module)console.log(JSON.stringify(execute(process.argv[2],JSON.parse(process.argv[3]),+process.argv[4])))
module.exports={execute}
