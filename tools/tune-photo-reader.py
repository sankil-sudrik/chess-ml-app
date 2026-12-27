"""Tune the two photo networks made by train-photo-reader.py. This made the files in web/engine; a CPU is enough.

    python tune-photo-reader.py RENDERS_DIR FREE_DIR OUT_DIR

RENDERS_DIR: the --data folder of train-photo-reader.py with a few train_* shards and the prepared ChessReD2K
photos_* files. FREE_DIR: its photo-reader_free.pt and photo-corners_free.pt.

1. corners: renders, renders with a printed border painted around the board, real ChessReD2K photos.
2. reader: renders and ChessReD2K, then also a second real chess set.
The second set is "chess-pieces-merged" by dopaul, CC BY 4.0 (huggingface.co/datasets/dopaul/chess-pieces-merged).
It has boxes, not squares, so the corner network places the boxes on the board. Photos with nearly the same
position never appear in both its training and its test part.
"""
import glob, importlib.util, itertools, multiprocessing as mp, pathlib, subprocess, sys
import cv2, numpy as np, pyarrow.parquet as pq, torch, torch.nn.functional as F
spec = importlib.util.spec_from_file_location("photo_train", pathlib.Path(__file__).with_name("train-photo-reader.py"))
t = importlib.util.module_from_spec(spec); sys.modules["photo_train"] = t; spec.loader.exec_module(t)
NM = [t.PIECES.index(x) for x in "bknpqrBKNPQR"]
SET2 = "https://huggingface.co/datasets/dopaul/chess-pieces-merged/resolve/main/data/"

def get(c, p):
    m = c(); m.load_state_dict({k: v.float() if v.is_floating_point() else v for k, v in torch.load(p, weights_only=True)["model_state_dict"].items()}); return m.eval()

# ---------------------------------------------------------------- printed borders
def paint(s,k,rng):
    """Draw a printed border around the rendered board in the small picture. s: SxSx3, k: a1,h1,h8,a8"""
    M=cv2.getPerspectiveTransform(np.float32([[0,0],[8,0],[8,8],[0,8]]),np.float32(k))
    q=lambda a,b=None:cv2.perspectiveTransform(np.float32([[[-a,-a],[8+a,-a],[8+a,8+a],[-a,8+a]]]),M)[0]
    w=rng.uniform(.3,1.6); 
    d=(M@np.array([[-w,-w,1],[8+w,-w,1],[8+w,8+w,1],[-w,8+w,1]]).T)[2]
    if (d<=.05).any(): return s
    big=cv2.resize(s,None,fx=3,fy=3,interpolation=cv2.INTER_LINEAR).astype(np.float32); f=lambda p:np.int32(np.round((p+.5)*3*16-8))
    fill=lambda p,c,im:cv2.fillConvexPoly(im,f(p),c,cv2.LINE_AA,4)
    board=np.zeros(big.shape[:2],np.uint8);fill(q(0),255,board);ring=np.zeros_like(board);fill(q(w),255,ring);ring[board>0]=0
    if ring.sum()==0: return s
    inside=s[cv2.fillConvexPoly(np.zeros(s.shape[:2],np.uint8),np.int32(k),1)>0].astype(np.float32)
    if len(inside)<50: return s
    g=inside.sum(1);lo,hi=inside[g<=np.percentile(g,30)].mean(0),inside[g>=np.percentile(g,70)].mean(0)
    c=[lo,hi,rng.uniform(0,255,3)][rng.choice(3,p=[.25,.45,.3])]+rng.normal(0,12,3)
    new=np.empty(big.shape,np.uint8);new[:]=np.clip(c,0,255)
    for _ in range(rng.integers(0,4)):          # printed lines
        a=rng.uniform(.03,w);cv2.polylines(new,[f(q(a))],True,[float(v) for v in (lo if c.sum()>(lo+hi).sum()/2 else hi)],int(rng.integers(1,7)),cv2.LINE_AA,4)
    if rng.random()<.6:                         # coordinates
        col=[float(v) for v in (lo if c.sum()>(lo+hi).sum()/2 else hi)]
        for i in range(8):
            for x,y in((i+.5,-w/2),(i+.5,8+w/2),(-w/2,i+.5),(8+w/2,i+.5)):
                p=cv2.perspectiveTransform(np.float32([[[x,y]]]),M)[0,0]*3;cv2.putText(new,'abcdefgh12345678'[i+8*(x<0 or x>8)],(int(p[0])-3,int(p[1])+3),cv2.FONT_HERSHEY_SIMPLEX,.3,col,1,cv2.LINE_AA)
    # pieces that stand in front of the border stay: they differ from the table around them
    r=ring>0;yy,xx=np.mgrid[0:big.shape[0]:1,0:big.shape[1]:1]/700.;A=np.stack([np.ones(xx.shape),xx,yy],2).astype(np.float32);u=r&(rng.random(r.shape)<.1)
    if u.sum()<60: return s
    z=np.linalg.lstsq(A[u],big[u],rcond=None)[0];e=np.abs(A[u]@z-big[u]).sum(1);o=e<=np.median(e)*1.5+1;z=np.linalg.lstsq(A[u][o],big[u][o],rcond=None)[0];near=np.abs(big-A@z).sum(2)
    keep=near<max(70,np.percentile(near[r],55));m=(ring/255.*keep)[...,None].astype(np.float32);m=cv2.GaussianBlur(m,(3,3),0)[...,None]
    big=big*(1-m)+new*m
    return cv2.resize(np.clip(big,0,255).astype(np.uint8),(s.shape[1],s.shape[0]),interpolation=cv2.INTER_AREA)

# ---------------------------------------------------------------- four corners that hold a chess board (the app does the same)
def candidates(h,n=9):
    h=torch.sigmoid(h.float());top=F.max_pool2d(h[None,None],9,1,4)[0,0];v,i=torch.where(h==top,h,0*h).flatten().topk(n);P=[]
    for p,j in zip(v.tolist(),i.tolist()):
        if p<3e-3: break
        y,x=divmod(j,128);y0,x0=max(0,y-2),max(0,x-2);b=h[y0:y+3,x0:x+3];s=b.sum();P.append((float((b.sum(0)*(torch.arange(b.shape[1])+x0)).sum()/s)*2+1,float((b.sum(1)*(torch.arange(b.shape[0])+y0)).sum()/s)*2+1,p))
    return np.array(P,np.float32).reshape(-1,3)
UV=np.float32([[x+a,y+b] for y in range(8) for x in range(8) for a,b in((.5,.5),(.22,.22),(.78,.22),(.22,.78),(.78,.78))])
PAR=np.array([(x+y)%2 for y in range(8) for x in range(8)])
def checker(g,q):
    """How well a grey picture shows 8 x 8 alternating squares inside q: 0..1"""
    M=cv2.getPerspectiveTransform(np.float32([[0,0],[8,0],[8,8],[0,8]]),np.array(q,np.float32,order="C"));p=cv2.perspectiveTransform(UV[None],M)
    v=cv2.remap(g,p[...,0],p[...,1],cv2.INTER_LINEAR,borderMode=cv2.BORDER_CONSTANT,borderValue=-1)[0].reshape(64,5);m=np.median(v,1)
    a=m.reshape(8,8);s=np.where(PAR.reshape(8,8)==0,1.,-1.)
    # every neighbour pair must change in the same direction
    d=np.concatenate([((a[:,1:]-a[:,:-1])*s[:,1:]).ravel(),((a[1:]-a[:-1])*s[1:]).ravel()]);scale=np.percentile(np.abs(d),70)+4
    return abs(np.clip(d/scale,-1,1).mean())
def best(h,small):
    P=candidates(h);g=cv2.cvtColor(small,cv2.COLOR_RGB2GRAY).astype(np.float32);R=[]
    for c in itertools.combinations(range(len(P)),4):
        q=P[list(c)];m=q[:,:2].mean(0);q=q[np.argsort(-np.arctan2(q[:,1]-m[1],q[:,0]-m[0]))];e=np.roll(q[:,:2],-1,0)-q[:,:2];f=np.roll(e,-1,0);z=e[:,0]*f[:,1]-e[:,1]*f[:,0]
        if (z>-60).any(): continue
        ck=checker(g,q[:,:2]);R.append((ck*3+np.log(q[:,2]).sum()*.08,ck,q[:,:2]))
    if not R: return None,0.
    r=max(R,key=lambda r:r[0]);return r[2],r[1]

# ---------------------------------------------------------------- the second chess set
def second_set(files,c,r):
    O=[];why={}
    with torch.no_grad():
        for a in [a for f in files for a in pq.read_table(f).to_pylist()]:
            A=a['annotations']
            if not len(A['class_id']): why['no labels']=why.get('no labels',0)+1;continue
            im=cv2.imdecode(np.frombuffer(a['image']['bytes'],np.uint8),1)[...,::-1];h,w=im.shape[:2];s,_,(q,dx,dy)=t.small(im,[[0,0]]*4);k,ck=best(c(t.norm(t.tensor(s[None],'cpu')))[0],s)
            if k is None or ck<.7: why['corners']=why.get('corners',0)+1;continue
            p=(k-np.float32([dx,dy]))/q;M=cv2.getPerspectiveTransform(np.array(p,np.float32,order='C'),np.float32([[0,0],[8,0],[8,8],[0,8]]))
            x,f=t.cut(im,p);g=r(t.norm(t.tensor(x[None],'cpu')),torch.tensor([f]))[0][0].argmax(-1).numpy();tries=[]
            for turn in range(4):   # some labels were made for the photo lying on its side
                y=np.zeros(64,np.uint8);clash=0;edge=0
                for K,X,Y,bw,bh in zip(A['class_id'],A['x_center'],A['y_center'],A['width'],A['height']):
                    for _ in range(turn): X,Y,bw,bh=1-Y,X,bh,bw
                    bw*=w;bh*=h;X*=w;Y*=h;m=min(bw,bh);fx=X+np.clip((w/2-X)/w*2,-1,1)*(bw-m)/2;fy=Y+(bh/2-.42*m if bh>=bw*.9 else np.clip((h*.75-Y)/h*2,-1,1)*(bh-m)/2)
                    u,v=cv2.perspectiveTransform(np.float32([[[fx,fy]]]),M)[0,0]
                    if -.15<u<8.15 and -.15<v<8.15:
                        u,v=np.clip([u,v],0,7.99);j=(7-int(v))*8+int(u);clash+=y[j]>0;y[j]=NM[K]
                tries.append((((y>0)!=(g>0)).sum()+clash,turn,y,clash))
            miss,turn,y,clash=min(tries,key=lambda a:a[0])
            if miss>4: why['labels do not fit']=why.get('labels do not fit',0)+1;continue
            why[f'turn{turn}']=why.get(f'turn{turn}',0)+1
            if clash or (y==6).sum()>1 or (y==12).sum()>1: why['unclear']=why.get('unclear',0)+1;continue
            O.append((x,f,y,s,k,im,p,edge))
    print('second set: kept',len(O),why,flush=True)
    D={'x':np.stack([o[0] for o in O]),'f':np.array([o[1] for o in O],np.float32),'y':np.stack([o[2] for o in O]),'s':np.stack([o[3] for o in O]),'k':np.stack([o[4] for o in O])}
    y=D['y'].reshape(-1,8,8);n=len(y);g=list(range(n))
    def f(i):
        while g[i]!=i:i=g[i]
        return i
    for i in range(n):
        for j in range(i): 
            if min((y[i]!=np.rot90(y[j],k)).sum() for k in range(4))<=8: g[f(i)]=f(j)
    c=np.array([f(i) for i in range(n)]);u,m=np.unique(c,return_counts=True);print('groups',sorted(m.tolist(),reverse=True))
    rng=np.random.default_rng(4);T=set();k=0
    for x in rng.permutation(u):
        if k+m[u==x][0]<=60 and m[u==x][0]<=40: T.add(x);k+=m[u==x][0]
    t_=np.array([x in T for x in c]);print('train',(~t_).sum(),'test',t_.sum(),'groups',len(T))
    return [Memory({k: v[q] for k, v in D.items()}) for q in (~t_, t_)]

class Memory:
    def __init__(self, d): self.x, self.s, self.f, self.y, self.k = d.get("x"), d["s"], d.get("f"), d["y"].astype(np.int64) if "y" in d else None, d["k"]
    def __len__(self): return len(self.k)

def painted(a): s, k, seed = a; return paint(np.array(s), k, np.random.default_rng(seed))

def main():
    data, free, out = map(pathlib.Path, sys.argv[1:4]); out.mkdir(exist_ok=True); torch.manual_seed(1); dev = "cuda" if torch.cuda.is_available() else "cpu"
    R = [t.Data(p[:-6]) for p in sorted(glob.glob(str(data / "train_*_z.npz")))]; A = [t.Data(data / "photos_train")]; val = t.Data(data / "photos_val")
    with mp.get_context("fork").Pool() as p: s = np.stack(p.map(painted, [(d.s[j], d.k[j], i * 10000 + j) for i, d in enumerate(R) for j in range(len(d))], 50))
    c = get(t.Corners, free / "photo-corners_free.pt").to(dev); t.train("corners", c, [(R, .3), ([Memory({"s": s, "k": np.concatenate([d.k for d in R])})], .4), (A, .3)], 25, 6e-4, 16, dev, out / "photo-corners.pt", 1); print("corners", t.test_corners(c, val, dev))
    files = [t.fetch(SET2 + f"{n}-00000-of-00001.parquet", data / f"set2_{n}.parquet") for n in ("train", "valid", "test")]
    r = get(t.Reader, free / "photo-reader_free.pt"); B, test = second_set(files, c.cpu(), r); r = r.to(dev)
    t.train("reader", r, [(R, .6), (A, .4)], 20, 5e-4, 16, dev, out / "photo-reader.pt", 3); print("second set not seen yet", t.test_reader(r, test, dev))
    t.train("reader", r, [(R, .45), (A, .3), ([B], .25)], 35, 5e-4, 16, dev, out / "photo-reader.pt", 3); print("ChessReD2K", t.test_reader(r, val, dev), "second set", t.test_reader(r, test, dev))

if __name__ == "__main__": main()
