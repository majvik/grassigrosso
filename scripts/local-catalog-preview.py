#!/usr/bin/env python3
"""macOS local catalogue preview: start | stop | status. Login-session job only; no autostart, tunnel or external listeners."""
import argparse, hashlib, os, pathlib, plistlib, secrets, shutil, signal, socket, sqlite3, subprocess, sys, time
ROOT=pathlib.Path(__file__).resolve().parents[1]
CACHE=pathlib.Path.home()/'Library/Caches/GrassigrossoCatalogPreview'
LABEL='local.grassigrosso.catalog-preview'
DOMAIN=f'gui/{os.getuid()}'
PLIST=CACHE/(LABEL+'.plist')
def state():
    return subprocess.run(['launchctl','print',DOMAIN+'/'+LABEL],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
def prepare_cache():
    CACHE.mkdir(mode=0o700,parents=True,exist_ok=True)
    if CACHE.is_symlink() or CACHE.stat().st_uid!=os.getuid():raise RuntimeError('Unsafe review cache directory')
    CACHE.chmod(0o700)
def serve():
    prepare_cache()
    node=shutil.which('node');assert node,'node not found'
    # This never touches strapi-catalog/.tmp/data.db or the project's leads DB.
    seed=ROOT/'strapi-catalog/database/seed/data.db';db=CACHE/'catalog.db';checksum=hashlib.sha256(seed.read_bytes()).hexdigest();mark=CACHE/'seed.sha256'
    if not db.exists() or not mark.exists() or checksum!=mark.read_text().strip():
        if db.exists():
            backup_dir=pathlib.Path(os.environ.get('GRASSI_BACKUP_DIR',str(ROOT.parent/'grassigrosso-backups'))) / 'preview-backups'
            backup_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
            backup=backup_dir/f'catalog-before-seed-{time.time_ns()}.db'
            with sqlite3.connect(db) as old,sqlite3.connect(backup) as out:old.backup(out)
            backup.chmod(0o600)
        with sqlite3.connect(f'{seed.as_uri()}?mode=ro',uri=True) as src,sqlite3.connect(db) as dst:src.backup(dst)
        mark.write_text(checksum+'\n')
    env=dict(os.environ);env.update({k:'' for k in ['BOT_TOKEN','CHAT_ID','CHAT_IDS','SMTP_HOST','SMTP_USER','SMTP_PASS','MAIL_FROM','MAIL_TO','STRAPI_TOKEN']})
    env.update(DB_PATH=str(CACHE/'scratch-leads.db'),QUEUE_FILE_PATH=str(CACHE/'empty-queue.json'),SITE_MODE='showcase',STRAPI_TELEMETRY_DISABLED='true',HOST='127.0.0.1',CATALOG_REVIEW_LOOPBACK='1',STRAPI_URL='http://127.0.0.1:18621',DATABASE_FILENAME=str(db),APP_KEYS=secrets.token_urlsafe(32)+','+secrets.token_urlsafe(32))
    for k in ['API_TOKEN_SALT','ADMIN_JWT_SECRET','TRANSFER_TOKEN_SALT','JWT_SECRET','ENCRYPTION_KEY']:env[k]=secrets.token_urlsafe(32)
    for port in (18620,18621,18622):
        with socket.socket() as s:s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',port))
    procs=[];state={'stop':False}
    def stop(*_):state['stop']=True
    for sig in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP):signal.signal(sig,stop)
    def start(name,cwd,args,e):
        with open(CACHE/(name+'.log'),'w') as log:
            procs.append(subprocess.Popen([node,*args],cwd=cwd,env={**env,**e},stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True))
    try:
        start('strapi',ROOT/'strapi-catalog',['node_modules/@strapi/strapi/bin/strapi.js','start'],{'PORT':'18621','NODE_ENV':'production'})
        start('api',ROOT,['server.cjs'],{'PORT':'18620','NODE_ENV':'development'})
        start('vite',ROOT,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','18622','--strictPort'],{'DEV_API_PORT':'18620'})
        while not state['stop'] and all(p.poll() is None for p in procs):time.sleep(.4)
        if not state['stop'] and any(p.poll() not in (0,None) for p in procs):raise RuntimeError('Preview exited unexpectedly; check the three logs in the review cache')
    finally:
        for p in procs:
            if p.poll() is None:
                try:os.killpg(p.pid,signal.SIGTERM)
                except ProcessLookupError:pass
        for p in procs:
            try:p.wait(7)
            except subprocess.TimeoutExpired:
                try:os.killpg(p.pid,signal.SIGKILL)
                except ProcessLookupError:pass
if __name__=='__main__':
    os.umask(0o077);p=argparse.ArgumentParser(description=__doc__);p.add_argument('action',choices=['start','stop','status','serve']);a=p.parse_args()
    if a.action=='serve':serve()
    elif a.action=='stop':
        if state():
            subprocess.run(['launchctl','bootout',DOMAIN+'/'+LABEL],check=True)
            # launchctl can report the job while teardown is still in progress.
            deadline=time.monotonic()+15
            while state() and time.monotonic()<deadline:time.sleep(.2)
            if state():raise RuntimeError('Preview did not stop within 15 seconds')
        print('Preview stopped. No login item is registered.')
    elif a.action=='status':print('Active: http://127.0.0.1:18622/catalog' if state() else 'Not loaded')
    else:
        if state():print('Already loaded: http://127.0.0.1:18622/catalog');sys.exit(0)
        prepare_cache();node=shutil.which('node');assert node
        data={'Label':LABEL,'ProgramArguments':[sys.executable,str(pathlib.Path(__file__).resolve()),'serve'],'WorkingDirectory':str(ROOT),'RunAtLoad':True,'KeepAlive':False,'StandardOutPath':str(CACHE/'service.log'),'StandardErrorPath':str(CACHE/'service-errors.log'),'EnvironmentVariables':{'HOME':str(pathlib.Path.home()),'PATH':str(pathlib.Path(node).parent)+':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'}}
        PLIST.write_bytes(plistlib.dumps(data))
        subprocess.run(['launchctl','bootstrap',DOMAIN,str(PLIST)],check=True)
        print('Started for this login session only: http://127.0.0.1:18622/catalog')
