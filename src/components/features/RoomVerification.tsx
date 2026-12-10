import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { Shield, Receipt, Camera, CheckCircle, ChevronLeft, Loader2, Copy, QrCode } from 'lucide-react';
import { PIX_CONFIG } from '../../config/pix';
import { buildPixPayload } from '../../utils/pix';

interface RoomVerificationProps {
  onBack: () => void;
  roomId: string;
}

export const RoomVerification: React.FC<RoomVerificationProps> = ({ onBack, roomId }) => {
  const { t } = useTranslation();
  const { rooms, submitVerification } = useEphemeralStore();
  const room = rooms.find(r => r.id === roomId);
  
  const [idPhoto, setIdPhoto] = useState<string | null>(null);
  const [paymentPhoto, setPaymentPhoto] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const pixReady = PIX_CONFIG.key.trim().length > 0;
  const pixCode = useMemo(
    () => (pixReady ? buildPixPayload({
      key: PIX_CONFIG.key,
      amount: PIX_CONFIG.amount,
      merchantName: PIX_CONFIG.merchantName,
      merchantCity: PIX_CONFIG.merchantCity,
      txid: PIX_CONFIG.txid,
    }) : ''),
    [pixReady]
  );

  useEffect(() => {
    if (!pixCode) return;
    let active = true;
    QRCode.toDataURL(pixCode, { margin: 1, width: 220 })
      .then(url => { if (active) setQrDataUrl(url); })
      .catch(() => { if (active) setQrDataUrl(null); });
    return () => { active = false; };
  }, [pixCode]);

  const copyPixCode = async () => {
    try {
      await navigator.clipboard.writeText(pixCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  if (!room) return null;

  const handleSubmit = () => {
    if (!idPhoto || !paymentPhoto) return;
    
    setIsSubmitting(true);
    // Simula upload para o servidor
    setTimeout(() => {
      submitVerification(roomId, { idDocument: !!idPhoto, paymentProof: !!paymentPhoto });
      setIsSubmitting(false);
      setIsSuccess(true);
    }, 2000);
  };

  if (isSuccess) {
    return (
      <div className="verification-screen success-state animate-fade-in">
        <div className="success-content">
          <div className="success-icon-wrapper shadow-glow">
            <CheckCircle size={60} className="icon-success" />
          </div>
          <h2 className="title-main-color">Solicitação Enviada!</h2>
          <p>Sua documentação para a sala <strong>{room.name}</strong> está em análise. Você receberá uma notificação quando for aprovada.</p>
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

        <section className="pix-section">
          <h3 className="section-title">Pagamento via Pix</h3>
          <p className="upload-desc">
            Valor: <strong>R$ {PIX_CONFIG.amount.toFixed(2).replace('.', ',')}</strong>. Pague e anexe o comprovante abaixo.
          </p>
          {pixReady ? (
            <div className="pix-card">
              {qrDataUrl ? (
                <img className="pix-qr" src={qrDataUrl} alt="QR Code Pix para pagamento da verificação" />
              ) : (
                <div className="pix-qr pix-qr-placeholder"><QrCode size={40} /></div>
              )}
              <button type="button" className="pix-copy-btn" onClick={copyPixCode} disabled={!pixCode}>
                <Copy size={16} /> {copied ? 'Código copiado!' : 'Copiar código Pix (copia e cola)'}
              </button>
            </div>
          ) : (
            <div className="pix-card pix-pending">
              <p>Chave Pix de recebimento ainda não configurada. O pagamento será liberado assim que a chave for informada.</p>
            </div>
          )}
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

        <section className="upload-section">
          <h3 className="section-title">Comprovante de Pagamento</h3>
          <p className="upload-desc">Print ou foto do comprovante do Pix pago para esta verificação.</p>
          <div className={`upload-box ${paymentPhoto ? 'has-file' : ''}`} onClick={() => setPaymentPhoto('mock-payment.jpg')}>
            {paymentPhoto ? (
              <div className="file-preview">
                <CheckCircle size={20} className="icon-success" />
                <span>Comprovante de pagamento anexado</span>
              </div>
            ) : (
              <>
                <Receipt size={32} className="upload-icon" />
                <span>Tirar ou anexar foto</span>
              </>
            )}
          </div>
        </section>

        <div className="submission-actions">
           <Button 
             onClick={handleSubmit} 
             fluid 
             disabled={!idPhoto || !paymentPhoto || isSubmitting}
             className="submit-btn shadow-glow"
           >
             {isSubmitting ? <><Loader2 size={20} className="spin" /> Enviando...</> : 'Enviar Documentação'}
           </Button>
           <p className="security-note">Seus dados são criptografados e usados apenas para fins de verificação.</p>
        </div>
      </div>

      <style>{`
        .pix-section { display: flex; flex-direction: column; }
        .pix-card { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 16px; border-radius: 20px; background: white; border: 1px solid rgba(0,0,0,0.04); }
        .pix-qr { width: 220px; height: 220px; border-radius: 12px; }
        .pix-qr-placeholder { display: flex; align-items: center; justify-content: center; background: #f1f1f1; color: #999; }
        .pix-copy-btn { display: inline-flex; align-items: center; gap: 8px; border: none; border-radius: 999px; padding: 10px 16px; background: var(--primary-color); color: #fff; font-weight: 700; cursor: pointer; }
        .pix-copy-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .pix-pending p { margin: 0; text-align: center; font-size: 0.9rem; }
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

        .upload-section { display: flex; flex-direction: column; gap: 8px; }
        .section-title { font-size: 0.9rem; color: var(--primary-dark); font-weight: 800; margin: 0 0 2px 5px; }
        .upload-desc { font-size: 0.75rem; color: #777; margin: 0 0 5px 5px; line-height: 1.4; }
        
        .upload-box { 
          height: 120px; background: white; border: 2px dashed #ddd; border-radius: 24px; 
          display: flex; flex-direction: column; align-items: center; justify-content: center; 
          gap: 12px; color: #999; cursor: pointer; transition: all 0.2s; 
        }
        .upload-box:hover { border-color: var(--primary-color); background: rgba(138, 136, 251, 0.02); }
        .upload-box.has-file { border-style: solid; border-color: #06D6A0; background: rgba(6, 214, 160, 0.05); color: #06D6A0; }
        .upload-icon { opacity: 0.5; }
        .upload-box span { font-size: 0.85rem; font-weight: 700; }
        
        .file-preview { display: flex; align-items: center; gap: 8px; font-weight: 800; color: #06D6A0; }

        .submission-actions { margin-top: 10px; text-align: center; }
        .submit-btn { height: 55px; border-radius: 18px; font-weight: 800; font-size: 1rem; }
        .security-note { font-size: 0.7rem; color: #999; margin-top: 15px; font-weight: 500; }
        
        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        
        .shadow-glow { box-shadow: 0 10px 30px rgba(138, 136, 251, 0.2); }
        .icon-success { color: #06D6A0; }
      `}</style>
    </div>
  );
};
