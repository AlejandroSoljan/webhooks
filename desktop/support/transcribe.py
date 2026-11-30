# Asisto | Version: 5.00.360 | Fecha: 2026-11-30
import os,sys,json
os.environ['HF_HUB_OFFLINE']='1'
os.environ['HF_HUB_DISABLE_TELEMETRY']='1'
from faster_whisper import WhisperModel
model=WhisperModel(sys.argv[1],device='cpu',compute_type='int8',cpu_threads=min(4,os.cpu_count() or 2),num_workers=1,local_files_only=True)
segments,info=model.transcribe(sys.argv[2],language='es',task='transcribe',beam_size=3,vad_filter=True,condition_on_previous_text=False)
text=' '.join(segment.text.strip() for segment in segments).strip()
print(json.dumps({'text':text,'language':'es'},ensure_ascii=True))
