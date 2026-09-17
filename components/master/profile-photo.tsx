'use client';
import { useEffect, useMemo, useState } from 'react';
import { Camera, ImagePlus, LoaderCircle, Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { initials, type Profile } from '@/lib/domain';
import { api } from './shared';

export function ProfileAvatar({
  person,
  className = '',
}: {
  person: Pick<Profile, 'id' | 'name' | 'avatar_updated_at'>;
  className?: string;
}) {
  const [failedVersion, setFailedVersion] = useState<string | null>(null);
  const version = person.avatar_updated_at || null;
  const showPhoto = version !== null && failedVersion !== version;
  return (
    <span className={`avatar profile-avatar ${className}`.trim()}>
      {showPhoto ? (
        // The URL is same-origin and the server always returns a validated image.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/profile-photo/${person.id}?v=${encodeURIComponent(version)}`}
          alt={person.name}
          onError={() => setFailedVersion(version)}
        />
      ) : (
        initials(person.name)
      )}
    </span>
  );
}

export function ProfilePhotoDialog({
  user,
  open,
  onOpenChange,
  onUpdated,
  onMessage,
}: {
  user: Profile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: (updatedAt: string | null) => void;
  onMessage: (message: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const preview = useMemo(
    () => (file ? URL.createObjectURL(file) : ''),
    [file],
  );
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  function choose(selected: File | undefined) {
    setError('');
    if (!selected) return setFile(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(selected.type)) {
      setFile(null);
      setError('Escolha uma imagem JPEG, PNG ou WebP.');
      return;
    }
    if (selected.size > 2 * 1024 * 1024) {
      setFile(null);
      setError('A foto deve ter no máximo 2 MB.');
      return;
    }
    setFile(selected);
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.set('photo', file);
      const result = await api<{ updated_at: string }>('/api/profile-photo', {
        method: 'PUT',
        body: form,
      });
      onUpdated(result.updated_at);
      onMessage('Foto de perfil atualizada.');
      setFile(null);
      onOpenChange(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível atualizar a foto.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api('/api/profile-photo', { method: 'DELETE', body: '{}' });
      onUpdated(null);
      onMessage('Foto removida. O avatar com iniciais voltou a ser usado.');
      setConfirmRemove(false);
      onOpenChange(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Não foi possível remover a foto.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setConfirmRemove(false);
        setError('');
        setFile(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="master-dialog profile-photo-dialog">
        <DialogTitle>Foto de perfil</DialogTitle>
        <DialogDescription>
          Use uma imagem JPEG, PNG ou WebP com até 2 MB.
        </DialogDescription>
        {confirmRemove ? (
          <div className="profile-photo-confirm">
            <strong>Remover a foto atual?</strong>
            <p>Seu avatar voltará a mostrar as iniciais do nome.</p>
            <div className="editor-actions">
              <button
                className="secondary"
                disabled={busy}
                onClick={() => setConfirmRemove(false)}
              >
                Cancelar
              </button>
              <button
                className="target-delete-confirm"
                disabled={busy}
                onClick={() => void remove()}
              >
                {busy ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Trash2 size={17} />
                )}
                {busy ? 'Removendo...' : 'Remover foto'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="profile-photo-preview">
              {preview ? (
                // Local object URL selected by the current user.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt="Prévia da nova foto" />
              ) : (
                <ProfileAvatar person={user} className="profile-avatar-large" />
              )}
              <span>
                <strong>{file ? file.name : user.name}</strong>
                <small>
                  {file
                    ? `${(file.size / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} KB`
                    : user.avatar_updated_at
                      ? 'Foto atual'
                      : 'Avatar com iniciais'}
                </small>
              </span>
            </div>
            {error && (
              <p className="alert error" role="alert">
                {error}
              </p>
            )}
            <div className="profile-photo-actions">
              <label className="secondary profile-photo-picker">
                <ImagePlus size={17} />
                {file ? 'Trocar arquivo' : 'Escolher foto'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(event) => choose(event.target.files?.[0])}
                />
              </label>
              {user.avatar_updated_at && !file && (
                <button
                  className="target-delete-button"
                  onClick={() => setConfirmRemove(true)}
                >
                  <Trash2 size={17} /> Remover foto
                </button>
              )}
            </div>
            <div className="editor-actions">
              <button
                className="secondary"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                Fechar
              </button>
              <button
                className="primary"
                disabled={!file || busy}
                onClick={() => void upload()}
              >
                {busy ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Camera size={17} />
                )}
                {busy ? 'Enviando...' : 'Salvar foto'}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
