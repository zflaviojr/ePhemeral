import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import QRCode from 'qrcode';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { compressImage } from '../../utils/compressImage';
import { buildPixPayload } from '../../utils/pix';
import { PIX_KEY, PIX_RECEIVER_NAME, PIX_CITY, VERIFICATION_AMOUNT } from '../../config/pix';
import { Shield, FileText, Camera, CheckCircle, ChevronLeft, Loader2, Copy, QrCode } from 'lucide-react';

interface RoomVerificationProps {
  onBack: () => void;
  roomId: string;
}

export const RoomVerification: React.FC<RoomVerificationProps> = ({ onBack, roomId }) => {
  const { t } = useTranslation();
  const { rooms, submitVerification } = useEphemeralStore();
  const room = rooms.find(r => r.id === roomId);

  const [idPhoto, setIdPhoto] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [pixCode, setPixCode] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const pixReady = PIX_KEY.length > 0;

  // Gera o copia e cola e o QR Code do Pix a partir da chave configurada.
  useEffect(() => {
    if (!pixReady) return;
    const code = buildPixPayload({
      key: PIX_KEY,
      receiverName: PIX_RECEIVER_NAME,
      city: PIX_CITY,
      amount: VERIFICATION_AMOUNT,
      txid: `EPH${roomId}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 25),
    });
    setPixCode(code);
    let cancelled = false;
    QRCode.toDataURL(code, { width: 220, margin: 1 })
      .then(url => { if (!cancelled) setQrUrl(url); })
      .catch(() => { if (!cancelled) setError('Não foi possível gerar o QR Code.'); });
    return () => { cancelled = true; };
  }, [pixReady, roomId]);

  if (!room) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pixCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Não foi possível copiar. Selecione o código e copie manualmente.');
    }
  };

  const handleReceipt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setReceipt(await compressImage(file, 1024, 0.8));
      setError(null);
    } catch {
      setError('Arquivo de imagem inválido. Envie uma foto ou print do comprovante.');
    }
  };

  const handleSubmit = () => {
    if (!idPhoto || !receipt) return;
    setIsSubmitting(true);
    try {
      submitVerification(roomId, receipt);
      setIsSuccess(true);
    } catch {
      setError('Falha ao enviar. Tente novamente.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isSuccess) {
    return (
      <div className="verification-screen success-state animate-fade-in">
        <div className="success-content">
          <div className="success-icon-wrapper shadow-glow">
            <CheckCircle size={60} className="icon-success" />
          </div>
          <h2 className="title-main-color">Solicitação Enviada!</h2>
          <p>Recebemos seu comprovante de pagamento para a sala <strong>{room.name}</strong>. Assim que o pagamento for conferido, a verificação é liberada e você recebe a notificação.</p>
          <Button onClick={onBack} fluid className="mt-xl">Voltar para Descoberta</Button>
        </div>
        <style>{`
          .verification-screen { padding: 40px 20px; min-height: 100vh; background: var(--bg-grey); display: flex; align-items: center; justify-content: center; text-align: center; }
          .success-content { max-width: 340px; }
          .success-icon-wrapper { width: 100px; height: 100px; background: white; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 30px; }
          .icon-success { color: #06D6A0; }
          .title-main-color { color: var(--primary-dark); font-weight: 800; margin-bottom: 15px; }
          .mt-xl { margin-top: 30px; }
        `}</style>
      </div>
    );
  }

  return (
    <div className="verification-screen animate-fade-in">
      <header className="verification-header glass-panel rounded-header shadow-sm">
        <button className="back-btn" onClick={onBack}><ChevronLeft size={24} /></button>
        <div className="header-text">
          <h1 className="title-main-color">{t('profile.owner_verification', 'Verificação de Proprietário')}</h1>
          <p className="subtitle">Sala: <strong>{room.name}</strong></p>
        </div>
      </header>

      <div className="verification-body">
        <Card className="info-card glass-panel shadow-sm">
          <Shield size={24} className="icon-main-color" />
          <div className="info-text">
            <h3>Por que verificar?</h3>
            <p>Salas verificadas ganham o selo de autenticidade, aparecem para todos no raio de alcance e permitem gerenciar o local com segurança.</p>
          </div>
        </Card>

        <section className="upload-section">
          <h3 className="section-title">1. Pagamento via Pix</h3>
          {pixReady ? (
            <Card className="pix-card glass-panel shadow-sm">
              {qrUrl ? <img src={qrUrl} alt="QR Code Pix" className="pix-qr" /> : <Loader2 size={28} className="spin icon-main-color" />}
              <p className="upload-desc">Escaneie o QR Code no app do seu banco ou use o código copia e cola.</p>
              <div className="pix-code" aria-label="Código Pix copia e cola">{pixCode}</div>
              <Button fluid variant="secondary" onClick={handleCopy} className="pix-copy-btn">
                {copied ? <><CheckCircle size={18} /> Código copiado</> : <><Copy size={18} /> Copiar código Pix</>}
              </Button>
            </Card>
          ) : (
            <Card className="pix-card glass-panel shadow-sm">
              <QrCode size={28} className="icon-main-color" />
              <p className="upload-desc">Chave Pix ainda não configurada. O pagamento será liberado assim que a conta de destino estiver cadastrada.</p>
            </Card>
          )}
        </section>

        <section className="upload-section">
          <h3 className="section-title">2. Comprovante de pagamento</h3>
          <p className="upload-desc">Print ou foto do comprovante de pagamento Pix.</p>
          <label className={`upload-box ${receipt ? 'has-file' : ''}`}>
            <input type="file" accept="image/*" className="visually-hidden" onChange={handleReceipt} />
            {receipt ? (
              <div className="file-preview">
                <CheckCircle size={20} className="icon-success" />
                <span>Comprovante anexado</span>
              </div>
            ) : (
              <>
                <FileText size={32} className="upload-icon" />
                <span>Anexar comprovante</span>
              </>
            )}
          </label>
        </section>

        <section className="upload-section">
          <h3 className="section-title">{t('profile.upload_id', 'Documento de Identidade')}</h3>
          <p className="upload-desc">Foto nítida do RG, CNH ou Passaporte do proprietário.</p>
          <div className={`upload-box ${idPhoto ? 'has-file' : ''}`} onClick={() => setIdPhoto('mock-id.jpg')}>
            {idPhoto ? (
              <div className="file-preview">
                <CheckCircle size={20} className="icon-success" />
                <span>Documento anexado</span>
              </div>
            ) : (
              <>
                <Camera size={32} className="upload-icon" />
                <span>Tirar ou anexar foto</span>
              </>
            )}
          </div>
        </section>

        <div className="submission-actions">
          {error && <p className="error-note">{error}</p>}
          <Button
            onClick={handleSubmit}
            fluid
            disabled={!idPhoto || !receipt || isSubmitting}
            className="submit-btn shadow-glow"
          >
            {isSubmitting ? <><Loader2 size={20} className="spin" /> Enviando...</> : 'Enviar Documentação'}
          </Button>
          <p className="security-note">Seus dados são criptografados e usados apenas para fins de verificação.</p>
        </div>
      </div>

      <style>{`
        .verification-screen { min-height: 100vh; background: var(--bg-grey); padding-bottom: 40px; font-family: 'Inter', sans-serif; }
        .verification-header { padding: 25px 20px; display: flex; align-items: center; gap: 15px; margin-bottom: 20px; }
        .back-btn { background: none; border: none; color: var(--primary-dark); cursor: pointer; padding: 5px; }
        .header-text h1 { font-size: 1.2rem; margin: 0; font-weight: 800; }
        .subtitle { font-size: 0.85rem; color: var(--text-secondary); margin: 2px 0 0; }

        .verification-body { padding: 0 20px; display: flex; flex-direction: column; gap: 25px; }
        .info-card { display: flex; gap: 15px; padding: 18px; border-radius: 24px; background: white; }
        .icon-main-color { color: var(--primary-color); flex-shrink: 0; }
        .info-text h3 { margin: 0 0 5px; font-size: 1rem; color: var(--primary-dark); font-weight: 700; }
        .info-text p { margin: 0; font-size: 0.8rem; color: var(--text-secondary); line-height: 1.5; }

        .pix-card { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 18px; border-radius: 24px; background: white; }
        .pix-qr { width: 220px; height: 220px; max-width: 100%; border-radius: 16px; }
        .pix-code { width: 100%; font-size: 0.68rem; color: var(--text-secondary); background: #f6f6fa; border-radius: 12px; padding: 10px; word-break: break-all; max-height: 80px; overflow-y: auto; font-family: monospace; }
        .pix-copy-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; }

        .upload-section { display: flex; flex-direction: column; gap: 8px; }
        .section-title { font-size: 0.9rem; color: var(--primary-dark); font-weight: 800; margin: 0 0 2px 5px; }
        .upload-desc { font-size: 0.75rem; color: #777; margin: 0 0 5px 5px; line-height: 1.4; }

        .upload-box {
          height: 120px; background: white; border: 2px dashed #ddd; border-radius: 24px;
          display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 12px; color: #999; cursor: pointer; transition: all 0.2s; position: relative;
        }
        .upload-box:hover { border-color: var(--primary-color); background: rgba(138, 136, 251, 0.02); }
        .upload-box.has-file { border-style: solid; border-color: #06D6A0; background: rgba(6, 214, 160, 0.05); color: #06D6A0; }
        .upload-icon { opacity: 0.5; }
        .upload-box span { font-size: 0.85rem; font-weight: 700; }
        .visually-hidden { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }

        .file-preview { display: flex; align-items: center; gap: 8px; font-weight: 800; color: #06D6A0; }

        .submission-actions { margin-top: 10px; text-align: center; }
        .submit-btn { height: 55px; border-radius: 18px; font-weight: 800; font-size: 1rem; }
        .security-note { font-size: 0.7rem; color: #999; margin-top: 15px; font-weight: 500; }
        .error-note { font-size: 0.8rem; color: #E5484D; margin: 0 0 12px; font-weight: 600; }

        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

        .shadow-glow { box-shadow: 0 10px 30px rgba(138, 136, 251, 0.2); }
        .icon-success { color: #06D6A0; }
      `}</style>
    </div>
  );
};
