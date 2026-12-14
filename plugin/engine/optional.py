"""Optional engines. Invoked only on explicit tracking requests."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import cv2
import numpy as np

cv2.setNumThreads(2)


def emit(**data):
    print(json.dumps(data), flush=True)


def read_frame(path):
    frame = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise ValueError("Unreadable preview frame")
    return frame


def mask_for(seed, size):
    region = seed["region"]
    mask = np.zeros(size, np.uint8)
    center = tuple(np.rint(seed["p"]).astype(int).tolist())
    axes = np.array([region["x"], region["y"]])*seed["r"]*seed["s"]
    angle = region["angle"]+seed["a"]
    if region["kind"] == "ellipse":
        cv2.ellipse(mask, center, tuple(np.rint(axes).astype(int).tolist()),
                    np.degrees(angle), 0, 360, 255, -1)
    else:
        vertices = region["pts"] if region["kind"] == "poly" else [[-1,-1],[1,-1],[1,1],[-1,1]]
        c, s = np.cos(angle), np.sin(angle)
        points = np.array(vertices)*axes @ np.array([[c,s],[-s,c]]) + center
        cv2.fillPoly(mask, [np.rint(points).astype(np.int32)], 255)
    return mask


def point(job):
    cfg = json.loads(job.read_text())
    seed, start, end, pivot = (cfg[k] for k in ("seed","start","end","pivot"))
    def frame(i):
        return read_frame(job.parent / ("f%d.jpg" % i))
    initial = frame(pivot)
    h,w = initial.shape[:2]
    samples = [None]*(end-start+1)
    samples[pivot-start] = [*seed["p"],1]
    ai = cfg["engine"] == "ai"
    if ai:
        root = Path(sys.prefix)
        if not (root/"tapnextpp.pt").is_file():
            raise RuntimeError("Install the optional AI pack with setup-engines.ps1 -AI")
        sys.path.insert(0, str(root/"models"))
        import torch
        from tapnet.tapnextpp.votsp2026.model import TAPNextPP
        torch.set_num_threads(2)
        model = TAPNextPP.from_checkpoint(root/"tapnextpp.pt", device="cpu",input_resolution=256)
    else:
        gray = cv2.cvtColor(initial, cv2.COLOR_BGR2GRAY)
        mask = mask_for(seed,(h,w))
        x,y,bw,bh = cv2.boundingRect(mask)
        if min(bw,bh)<4 or cv2.meanStdDev(gray,mask=mask)[1][0,0]<2:
            raise ValueError("Choose a larger target with more texture.")
        template = gray[y:y+bh,x:x+bw].astype(np.float32)
        weights = mask[y:y+bh,x:x+bw].astype(np.float32)/255
        template = (template - np.sum(template*weights)/weights.sum())*weights
        energy = np.sum(template**2)
    for d,limit in [(1,end),(-1,start)]:
        if limit==pivot:
            continue
        pos = np.array(seed["p"],np.float32)
        if ai:
            _,_,state = model.track_frame(initial,pos[None,:])
        for i in range(pivot+d,limit+d,d):
            image = frame(i)
            if ai:
                pts,vis,state = model.track_frame(image,state=state)
                score = float(bool(vis[0]) and bool(np.isfinite(pts[0]).all()))
                if score:
                    pos = np.clip(pts[0],[0,0],[w-1,h-1])
            else:
                radius = int(seed.get("reach") or 24)
                a,b = np.rint(pos-seed["p"]).astype(int)+[x,y]
                left,top = max(0,a-radius),max(0,b-radius)
                roi = cv2.cvtColor(image[top:b+bh+radius,left:a+bw+radius],cv2.COLOR_BGR2GRAY).astype(np.float32)
                def corr(img,kernel):
                    return cv2.matchTemplate(img,kernel,cv2.TM_CCORR)
                variance = corr(roi*roi,weights)-corr(roi,weights)**2/weights.sum()
                scores = corr(roi,template)/np.sqrt(np.maximum(variance,1)*energy)
                _,score,_,best = cv2.minMaxLoc(scores)
                if score>=.55:
                    pos = np.array(seed["p"])+[left+best[0]-x,top+best[1]-y]
                else:
                    score=0.
            samples[i-start] = [float(pos[0]),float(pos[1]),score]
    Path(str(job)+".out").write_text(json.dumps(samples,allow_nan=False))


def camera(args):
    import pycolmap as pc
    folder = Path(args.previews)
    folder.mkdir(exist_ok=True,parents=True)
    ffmpeg = Path(__file__).resolve().parents[1]/"bin"/"win"/"ffmpeg.exe"
    video = cv2.VideoCapture(args.input)
    sw,sh = [int(video.get(i)) for i in (3,4)]
    video.release()
    emit(stage="decode",pct=3)
    with tempfile.TemporaryDirectory(dir=folder.parent) as tmp:
        work=Path(tmp)
        images=work/"frames"
        images.mkdir()
        subprocess.run([str(ffmpeg) if ffmpeg.exists() else "ffmpeg","-loglevel","error","-nostdin",
            "-ss",str(args.start),"-i",args.input,"-t",str(args.duration),"-an","-vf",
            "fps=%s,scale=%d:-2"%(args.fps,args.width),"-threads","2","-q:v","3",
            "-start_number","0",str(images/"p%05d.jpg")],check=True)
        files=sorted(images.glob("*.jpg"))
        if len(files)<3:
            raise ValueError("COLMAP needs at least three frames with camera translation.")
        h,w=read_frame(files[0]).shape[:2]
        db=work/"features.db"
        emit(stage="solve",pct=15)
        opts=pc.FeatureExtractionOptions()
        opts.num_threads=2
        opts.sift.max_num_features=1200
        opts.sift.first_octave=0
        pc.extract_features(db,images,camera_mode=pc.CameraMode.SINGLE,
            reader_options=pc.ImageReaderOptions(camera_model="SIMPLE_PINHOLE"),
            extraction_options=opts,device=pc.Device.cpu)
        emit(stage="solve",pct=43)
        match=pc.FeatureMatchingOptions()
        match.num_threads=2
        pc.match_sequential(db,pairing_options=pc.SequentialPairingOptions(overlap=4),matching_options=match,device=pc.Device.cpu)
        emit(stage="solve",pct=65)
        options=pc.IncrementalPipelineOptions()
        options.num_threads=2
        options.mapper.init_min_tri_angle=2.0
        options.mapper.init_min_num_inliers=45
        options.ba_refine_principal_point=False
        models=pc.incremental_mapping(db,images,work/"maps",options=options)
        if not models:
            raise ValueError("COLMAP could not reconstruct this shot. Try more parallax or the built-in solver.")
        model=max(models.values(),key=lambda r:r.num_reg_images())
        cams=[None]*len(files)
        for image in model.images.values():
            pose=image.cam_from_world()
            if pose is None:
                continue
            cams[int(image.name[1:-4])]={"R":pose.rotation.matrix().flatten().tolist(),"t":pose.translation.tolist()}
        if None in cams:
            raise ValueError("COLMAP missed %d frames. Shorten the shot or use the built-in solver."%cams.count(None))
        f,cx,cy=next(iter(model.cameras.values())).params.tolist()
        points=[dict(id=i,p=p.xyz.tolist(),err=p.error) for i,p in model.points3D.items()]
        for file in files:
            os.replace(file,folder/file.name)
        data=dict(ok=True,cams=cams,points=points,f=f,cx=cx,cy=cy,k1=0,width=w,height=h,
                  srcWidth=sw or w,srcHeight=sh or h,frames=len(cams),fps=args.fps,
                  stats=dict(rms=model.compute_mean_reprojection_error()),solver="colmap")
        Path(args.out).write_text(json.dumps(data,allow_nan=False))
    emit(ok=True,stage="done",pct=100)


if __name__=="__main__":
    try:
        if sys.argv[1]=="point":
            point(Path(sys.argv[2]))
        else:
            parser=argparse.ArgumentParser()
            for k in ["input","out","previews","fps","duration","start","width","fov"]:
                parser.add_argument("--"+k,type=int if k=="width" else float if k in ("fps","duration","start","fov") else str)
            parser.add_argument("--lens",action="store_true")
            camera(parser.parse_args(sys.argv[2:]))
    except Exception as e:
        emit(ok=False,error=str(e))
        sys.exit(str(e))
