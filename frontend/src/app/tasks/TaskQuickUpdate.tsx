import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { ArrowPathIcon, CheckCircleIcon, CheckIcon, PhotoIcon, PlayCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { taskProgressNoteLimit } from './task-progress';
import styles from './tasks.module.css';

export type QuickUpdateSubmission = {
  action: 'COMPLETED' | 'PROGRESS';
  note?: string;
  requestKey: string;
  photo?: File;
};

const choices = [
  { option: 'done', label: 'Done', icon: CheckCircleIcon },
  { option: 'working', label: 'Working', icon: PlayCircleIcon },
] as const;

const photoMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
const maxPhotoBytes = 2 * 1024 * 1024;
const maxCaptureDimension = 1600;

export function taskUpdatePhotoError(file: File) {
  if (!photoMimeTypes.includes(file.type) || !file.size) {
    return /^image\/hei[cf](?:-sequence)?$/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
      ? 'HEIC and HEIF photos are unsupported. Choose a JPEG, PNG or WebP photo from Gallery.'
      : 'Choose a JPEG, PNG or WebP photo.';
  }
  return file.size > maxPhotoBytes ? 'Choose a photo no larger than 2 MB.' : undefined;
}

type CameraState = 'requesting' | 'ready' | 'capturing' | { error: string } | null;
type CameraSession = {
  controller: AbortController;
  video: HTMLVideoElement;
  stream?: MediaStream;
};

function prefersNativeCapture(input: HTMLInputElement) {
  const { userAgent, maxTouchPoints } = navigator;
  return 'capture' in input && (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) ||
    (maxTouchPoints > 1 && /Macintosh/.test(userAgent)));
}

function openFilePicker(input: HTMLInputElement | null) {
  if (!input) return;
  input.value = '';
  input.click();
}

function stopCameraStream(session: CameraSession) {
  session.stream?.getTracks().forEach((track) => track.stop());
  session.stream = undefined;
  session.video.srcObject = null;
}

function cameraError(failure: unknown) {
  switch (failure instanceof DOMException ? failure.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission was denied or blocked. Check your browser and device settings.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found. Connect a camera or upload from Gallery.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy or unavailable. Close other apps using it or upload from Gallery.';
    default:
      return 'Could not start the camera. Try again or upload from Gallery.';
  }
}

function TaskPhotoPicker({ label, disabled, onSelect }: {
  label: string;
  disabled: boolean;
  onSelect: (file: File) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const captureInput = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const session = useRef<CameraSession>(null);
  const titleId = useId();
  const dialogId = useId();
  const [camera, setCamera] = useState<CameraState>(null);

  const stopCamera = useCallback(() => {
    const current = session.current;
    session.current = null;
    if (!current) return;
    current.controller.abort();
    stopCameraStream(current);
  }, []);

  const dismiss = useCallback(() => {
    stopCamera();
    setCamera(null);
    dialog.current?.close();
  }, [stopCamera]);

  useEffect(() => {
    function closeOnNavigation() {
      if (session.current) dismiss();
    }
    function closeWhenHidden() {
      if (document.hidden) closeOnNavigation();
    }
    window.addEventListener('pagehide', closeOnNavigation);
    document.addEventListener('visibilitychange', closeWhenHidden);
    return () => {
      window.removeEventListener('pagehide', closeOnNavigation);
      document.removeEventListener('visibilitychange', closeWhenHidden);
      stopCamera();
    };
  }, [dismiss, stopCamera]);

  function showCameraError(message: string) {
    stopCamera();
    setCamera({ error: message });
  }

  async function startBrowserCamera() {
    if (session.current) return;
    cancelButton.current?.focus({ preventScroll: true });
    if (!window.isSecureContext) {
      showCameraError('Camera access requires a secure connection (HTTPS). You can still upload from Gallery.');
      return;
    }
    const mediaDevices = navigator.mediaDevices;
    const preview = video.current;
    if (!mediaDevices?.getUserMedia || !preview) {
      showCameraError('This browser does not support camera capture. You can still upload from Gallery.');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const current: CameraSession = { controller, video: preview };
    session.current = current;
    setCamera('requesting');
    try {
      const stream = await mediaDevices.getUserMedia({ video: true, audio: false });
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      current.stream = stream;
      const tracks = stream.getVideoTracks();
      if (!tracks.some((track) => track.readyState === 'live')) {
        showCameraError('No camera was found. Connect a camera or upload from Gallery.');
        return;
      }
      for (const track of tracks) {
        track.addEventListener('ended', () => {
          showCameraError('The camera was disconnected or stopped. Try again or upload from Gallery.');
        }, { signal });
      }
      preview.srcObject = stream;
      await preview.play();
      if (!signal.aborted) setCamera('ready');
    } catch (failure) {
      if (!signal.aborted) showCameraError(cameraError(failure));
    }
  }

  function clickPhoto() {
    const input = captureInput.current;
    if (input && prefersNativeCapture(input)) {
      dismiss();
      openFilePicker(input);
      return;
    }
    void startBrowserCamera();
  }

  async function capturePhoto() {
    const current = session.current;
    if (camera !== 'ready' || !current?.stream) return;
    const { signal } = current.controller;
    const preview = current.video;
    const { videoWidth, videoHeight } = preview;
    if (!videoWidth || !videoHeight || preview.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      showCameraError('Could not get a camera frame. Try again or upload from Gallery.');
      return;
    }

    setCamera('capturing');
    try {
      const scale = Math.min(1, maxCaptureDimension / Math.max(videoWidth, videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(videoWidth * scale));
      canvas.height = Math.max(1, Math.round(videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas is unavailable');
      context.drawImage(preview, 0, 0, canvas.width, canvas.height);
      stopCameraStream(current);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
      if (signal.aborted) return;
      if (blob?.type !== 'image/jpeg') throw new Error('JPEG encoding failed');
      const file = new File([blob], 'task-photo.jpg', { type: blob.type });
      dismiss();
      onSelect(file);
    } catch {
      if (!signal.aborted) showCameraError('Could not capture a JPEG photo. Try again or upload from Gallery.');
    }
  }

  return (
    <>
      <button type="button" className={`${styles.quickUpdateIcon} ${styles.quickUpdatePhoto}`}
        aria-label={label} title={label} disabled={disabled} aria-haspopup="dialog" aria-controls={dialogId}
        onClick={() => dialog.current?.showModal()}>
        <PhotoIcon aria-hidden="true" className="size-5" />
      </button>
      <input ref={galleryInput} type="file" accept={photoMimeTypes.join(',')} hidden disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) onSelect(file);
        }} />
      <input ref={captureInput} type="file" accept="image/*" capture="environment" hidden disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) onSelect(file);
        }} />
      <dialog ref={dialog} id={dialogId} aria-labelledby={titleId} className={`workspace-panel ${styles.photoDialog}`}
        onCancel={(event) => { event.preventDefault(); dismiss(); }}
        onClose={() => {
          if (dialog.current?.open) return;
          stopCamera();
          setCamera(null);
        }}>
        <h2 id={titleId}>{camera ? 'Take a photo' : 'Choose a photo'}</h2>
        <div hidden={camera !== 'requesting' && camera !== 'ready'}>
          <video ref={video} className={styles.photoPreview} aria-label="Live camera preview" muted playsInline />
        </div>
        {camera === 'requesting' ? <p role="status" className={styles.photoDialogStatus}>Allow camera access to continue.</p> : null}
        {camera === 'capturing' ? <p role="status" className={styles.photoDialogStatus}>Preparing photo…</p> : null}
        {camera && typeof camera === 'object' ? <p role="alert" className={styles.photoDialogError}>{camera.error}</p> : null}
        <div className={styles.photoDialogActions}>
          {!camera || typeof camera === 'object' ? <button type="button" className="overview-outline-action"
            onClick={clickPhoto}>{camera ? 'Try camera again' : 'Click Photo'}</button> : null}
          {camera === 'requesting' || camera === 'ready' || camera === 'capturing' ? (
            <button type="button" className="overview-outline-action" disabled={camera !== 'ready'}
              onClick={() => void capturePhoto()}>Capture Photo</button>
          ) : null}
          <button type="button" className="overview-outline-action" onClick={() => {
            dismiss();
            openFilePicker(galleryInput.current);
          }}>Upload from Gallery</button>
          <button ref={cancelButton} type="button" className="overview-outline-action" onClick={dismiss}>Cancel</button>
        </div>
      </dialog>
    </>
  );
}

export function TaskUpdateNoteField({ field, label, placeholder, note, required, busy, unavailable, errorId,
  photo, onChange, onSelectPhoto, onClose }: {
  field: Ref<HTMLTextAreaElement>;
  label: string;
  placeholder: string;
  note: string;
  required: boolean;
  busy: boolean;
  unavailable?: boolean;
  errorId?: string;
  photo?: File;
  onChange: (note: string) => void;
  onSelectPhoto: (file: File) => void;
  onClose: () => void;
}) {
  return (
    <div className={styles.quickUpdateNoteField}>
      <TaskPhotoPicker label={photo ? 'Change selected image' : 'Choose image'} disabled={busy} onSelect={onSelectPhoto} />
      <textarea ref={field} className={styles.quickUpdateNote} rows={1} maxLength={taskProgressNoteLimit}
        aria-label={label} aria-describedby={errorId} placeholder={placeholder} value={note} required={required} disabled={busy}
        onChange={(event) => onChange(event.target.value)} />
      <div className={styles.quickUpdateActions}>
        <button type="button" className={styles.quickUpdateIcon} aria-label="Close update" title="Close update"
          disabled={busy} onClick={onClose}>
          <XMarkIcon aria-hidden="true" className="size-4" />
        </button>
        <button type="submit" className={styles.quickUpdateIcon} aria-label={busy ? 'Saving update' : 'Save update'} title="Save update"
          disabled={busy || unavailable || (required && !note.trim())}>
          {busy ? <ArrowPathIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
            : <CheckIcon aria-hidden="true" className="size-4" />}
        </button>
      </div>
    </div>
  );
}

type QuickUpdateOption = (typeof choices)[number]['option'];

type Props = {
  taskTitle: string;
  active: boolean;
  requireDoneNote?: boolean;
  onActivate: () => void;
  onCancel: () => void;
  onSave: (submission: QuickUpdateSubmission) => Promise<void>;
  children: (actions: ReactNode) => ReactNode;
};

export function TaskQuickUpdate({ taskTitle, active, requireDoneNote = false, onActivate, onCancel, onSave, children }: Props) {
  const [option, setOption] = useState<QuickUpdateOption>();
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<File>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const actions = useRef<HTMLDivElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const pending = useRef(false);
  const retry = useRef<{ signature: string; photo: File | undefined; key: string }>(null);
  const selected = active ? option : undefined;
  const savedNote = note.trim();
  const working = selected === 'working';
  const requiresNote = working || (selected === 'done' && requireDoneNote);

  useEffect(() => {
    if (selected) noteField.current?.focus();
  }, [selected]);

  function selectPhoto(file: File) {
    const error = taskUpdatePhotoError(file);
    if (error) {
      setError(error);
      return;
    }
    setPhoto(file);
    if (retry.current?.photo) retry.current = null;
    setError('');
  }

  function close() {
    setOption(undefined);
    setNote('');
    setPhoto(undefined);
    if (retry.current?.photo) retry.current = null;
    setError('');
    onCancel();
    requestAnimationFrame(() => {
      actions.current?.querySelector<HTMLButtonElement>(`button[data-option="${selected}"]`)?.focus({ preventScroll: true });
    });
  }

  async function submit() {
    if (!selected || pending.current) return;
    if (requiresNote && !savedNote) {
      setError(working ? 'Enter progress details.' : 'Enter a completion note.');
      return;
    }
    if (savedNote.length > taskProgressNoteLimit) {
      setError('Keep the update within 2,000 characters.');
      return;
    }
    const action = selected === 'done' ? 'COMPLETED' : 'PROGRESS';
    const signature = JSON.stringify([action, savedNote]);
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      if (retry.current?.signature !== signature || retry.current.photo !== photo) {
        retry.current = { signature, photo, key: crypto.randomUUID() };
      }
      await onSave({
        action,
        note: savedNote || undefined,
        requestKey: retry.current.key,
        ...(photo ? { photo } : {}),
      });
      retry.current = null;
      setOption(undefined);
      setNote('');
      setPhoto(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the update.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return children(
    <div ref={actions} className={styles.quickUpdateOptions} role="group" aria-label={'Quick update for ' + taskTitle}>
      {selected ? (
        <form className={styles.quickUpdateForm} data-option={selected} aria-busy={saving}
          aria-label={working ? 'Working update' : 'Done update'} onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}>
          <TaskUpdateNoteField field={noteField} label={working ? 'Progress details' : requiresNote ? 'Note' : 'Note (optional)'}
            placeholder={working ? 'Details' : 'Note'} note={note} required={requiresNote} busy={saving}
            errorId={error ? errorId : undefined} photo={photo} onSelectPhoto={selectPhoto} onClose={close}
            onChange={(value) => { setNote(value); setError(''); }} />
        </form>
      ) : choices.map(({ option: value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          className={styles.quickUpdateChoice}
          data-option={value}
          disabled={saving}
          onClick={() => {
            setOption(value);
            setNote('');
            setPhoto(undefined);
            if (retry.current?.photo) retry.current = null;
            setError('');
            onActivate();
          }}
        >
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          {label}
        </button>
      ))}
      {selected && photo ? <p role="status" className={styles.quickUpdatePhotoName} title={photo.name}>Selected photo · {photo.name}</p> : null}
      {selected && error ? <p id={errorId} role="alert" className={styles.quickUpdateError}>{error}</p> : null}
    </div>
  );
}
