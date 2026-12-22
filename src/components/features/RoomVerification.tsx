import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import QRCode from 'qrcode';
import { useEphemeralStore, type PixPayment } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { compressImage } from '../../utils/compressImage';
import { Shield, Camera, CheckCircle, XCircle, ChevronLeft, Loader2, Copy, QrCode, Receipt } from 'lucide-react';
import { brl } from '../../utils/plans';


interface RoomVerificationProps {
  onBack: () => void;
  roomId: string;
}

const PIX_ERRORS: Record<string, string> = {
  invalid_email: 'Informe um e-mail válido.',
  pix_not_configured: 'O pagamento via Pix ainda não está disponível. Tente novamente mais tarde.',
  forbidden: 'Somente o criador da sala pode verificá-la.',
  room_not_found: 'Sala não encontrada.',
  no_plan: 'Esta sala não tem tempo de vida definido. Crie uma nova sala fixa.',
  offline: 'Sem conexão com o servidor. Tente novamente.',
  timeout: 'O servidor não respondeu a tempo. Tente novamente.',
};

const SUBMIT_ERRORS: Record<string, string> = {
  paid_amount_invalid: 'Informe o valor pago, como 0,99 ou 29,99.',
  payment_proof_required: 'Anexe o comprovante de pagamento.',
  id_doc_required: 'Anexe o documento de identidade do proprietário.',
  charge_not_found: 'Gere a cobrança Pix antes de enviar o comprovante.',
  receipt_already_used: 'Este comprovante já foi usado em outra sala.',
  save_failed: 'Não foi possível salvar o comprovante. Tente novamente.',
  forbidden: 'Somente o criador da sala pode verificá-la.',
  not_fixed_room: 'Só salas fixas podem ser verificadas.',
  room_not_found: 'Sala não encontrada.',
  offline: 'Sem conexão com o servidor. Tente novamente.',
  timeout: 'O servidor não respondeu a tempo. Tente novamente.',
  already_queued: 'Este comprovante já está na fila de verificação.',
  already_verified: 'Esta sala já foi verificada.',
  unvalidated: 'Esta sala não foi validada e não aceita novos comprovantes.',
  attempts_exhausted: 'Limite de tentativas atingido.',
  same_receipt: 'Envie outro comprovante. Este já foi analisado.',
};

const centsLabel = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;

// Fluxo de verificação: 1) pagar via Pix, 2) enviar o comprovante de PAGAMENTO e o documento.
export const RoomVerification: React.FC<RoomVerificationProps> = ({ onBack, roomId }) => {
  const { t } = useTranslation();
  const { rooms, user, updateUser, submitVerification, getPixPayment, getPixStatus } = useEphemeralStore();
  // E-mail do cadastro: pedido só quando ainda não existe; depois o Pix sai direto com ele.
  const savedEmail = user?.email ?? '';
  const [emailInput, setEmailInput] = useState(savedEmail);
  const [emailError, setEmailError] = useState<string | null>(null);
  const room = rooms.find(r => r.id === roomId);

  const [pix, setPix] = useState<PixPayment | null>(null);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [paymentProof, setPaymentProof] = useState<string | null>(null);
  const [idPhoto, setIdPhoto] = useState<string | null>(null);
  const [paidAmount, setPaidAmount] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const proofInputRef = useRef<HTMLInputElement>(null);
  const idInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!savedEmail) return;
    let cancelled = false;
    getPixPayment(roomId, savedEmail).then(res => {
      if (cancelled) return;
      setPix(res);
      if (res.ok && res.status === 'paid') setPaidConfirmed(true);
    });
    return () => { cancelled = true; };
  }, [roomId, getPixPayment, savedEmail]);

  // Polling: enquanto o Pix não foi confirmado, o cliente pergunta ao servidor a cada 5 s.
  useEffect(() => {
    if (!pix || !pix.ok || paidConfirmed) return;
    let cancelled = false;
    const check = () => {
      getPixStatus(roomId).then(res => {
        if (!cancelled && res.ok && res.status === 'paid') setPaidConfirmed(true);
      });
    };
    check();
    const timer = window.setInterval(check, 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [pix, paidConfirmed, roomId, getPixStatus]);

  useEffect(() => {
    if (!pix || !pix.ok) return;
    let cancelled = false;
    QRCode.toDataURL(pix.brCode, { margin: 1, width: 220, errorCorrectionLevel: 'M' })
      .then(url => { if (!cancelled) setQrUrl(url); })
      .catch(() => { if (!cancelled) setQrUrl(null); });
    return () => { cancelled = true; };
  }, [pix]);

  if (!room) return null;

  // Salva o e-mail no perfil (EditProfile também permite trocá-lo).
  const saveEmail = () => {
    const value = emailInput.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setEmailError('Informe um e-mail válido.');
      return;
    }
    updateUser({ email: value });
  };

  const pickImage = (file: File | undefined, maxWidth: number, setter: (v: string) => void) => {
    if (!file) return;
    compressImage(file, maxWidth, 0.8).then(setter).catch(() => setter(''));
  };

  const copyPixCode = async () => {
    if (!pix || !pix.ok) return;
    try {
      await navigator.clipboard.writeText(pix.brCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  // Com o Pix confirmado não há comprovante a enviar. Senão, o servidor confere o valor, a data e o reuso do comprovante.
  const handleSubmit = async () => {
    if (!idPhoto) return;
    if (!paidConfirmed && (!paymentProof || !paidAmount.trim())) return;
    setIsSubmitting(true);
    setSubmitError(null);
    const res = paidConfirmed
      ? await submitVerification(roomId, null, idPhoto, null)
      : await submitVerification(roomId, paymentProof, idPhoto, paidAmount.trim());
    setIsSubmitting(false);
    if (res.ok) {
      setIsSuccess(true);
      return;
    }
    if (res.error === 'amount_mismatch') {
      setSubmitError(`O valor do comprovante (${centsLabel(res.paidCents ?? 0)}) não confere com a cobrança desta sala (${centsLabel(res.expectedCents ?? 0)}).`);
      return;
    }
    setSubmitError(SUBMIT_ERRORS[res.error] ?? 'Não foi possível enviar. Tente novamente.');
  };

  // Estados de resultado: comprovante na fila (ou enviado agora) e sala não validada de vez.
  const verifyStatus = room.verification?.status;
  const resultState: 'queued' | 'unvalidated' | null =
    verifyStatus === 'unvalidated' ? 'unvalidated'
      : (isSuccess || room.isPending || verifyStatus === 'queued') ? 'queued'
        : null;

  if (resultState) {
    const unvalidated = resultState === 'unvalidated';
    return (
      <div className="verification-screen success-state animate-fade-in">
        <div className="success-content">
          <div className="success-icon-wrapper shadow-glow">
            {unvalidated
              ? <XCircle size={60} className="icon-danger" />
              : <CheckCircle size={60} className="icon-success" />}
          </div>
          <h2 className="title-main-color">{unvalidated ? 'Sala não validada' : 'Comprovante na fila'}</h2>
          {unvalidated ? (
            <p>A sala <strong>{room.name}</strong> não foi validada{room.verification?.reason ? `: ${room.verification.reason}` : '.'} Ela some da descoberta em 10 minutos.</p>
          ) : (
            <p>A sala <strong>{room.name}</strong> está na fila de verificação. O resultado aparece na descoberta.</p>
          )}
          <Button onClick={onBack} fluid className="mt-xl">Finalizar e Voltar</Button>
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

  const expectedAmount = pix && pix.ok ? pix.amount : '';
  const amountMatches = !!expectedAmount && paidAmount.trim() !== ''
    && Math.round(Number(paidAmount.replace(',', '.')) * 100) === Math.round(Number(expectedAmount) * 100);
  const amountLabel = expectedAmount ? brl(expectedAmount) : null;
  const planLabel = pix && pix.ok ? pix.durationLabel : undefined;

  return (
    <div className="verification-screen ph-theme ph-page animate-fade-in">
      <header className="verification-header ph-page-header">
        <button className="ph-back-btn" onClick={onBack} aria-label="Voltar"><ChevronLeft size={24} /></button>
        <div className="header-text">
          <h1 className="title-main-color">{t('profile.owner_verification', 'Verificação de Proprietário')}</h1>
          <p className="subtitle">Sala: <strong>{room.name}</strong></p>
        </div>
      </header>

      <div className="verification-body">
        {verifyStatus === 'not_validated' && (
          <Card className="info-card glass-panel shadow-sm">
            <XCircle size={24} className="icon-danger" />
            <div className="info-text">
              <h3>Comprovante não validado</h3>
              <p>{room.verification?.reason || 'O comprovante não pôde ser conferido.'} Envie outro comprovante e o documento. Se não validar de novo, a sala fica não validada e some em 10 minutos.</p>
            </div>
          </Card>
        )}
        <Card className="info-card glass-panel shadow-sm">
          <Shield size={24} className="icon-main-color" />
          <div className="info-text">
            <h3>Por que verificar?</h3>
            <p>Salas verificadas ganham o selo de autenticidade e aparecem para todos no raio de alcance. Pague pelo Pix. Quando o pagamento for confirmado, não é preciso enviar comprovante.</p>
          </div>
        </Card>

        <section className="upload-section">
          <h3 className="section-title"><QrCode size={16} /> 1. Pague via Pix</h3>
          {!savedEmail && (
            <Card className="pix-card glass-panel shadow-sm">
              <p className="pix-hint">Informe o e-mail do seu cadastro para gerar o Pix. Ele fica salvo no seu perfil e não será pedido de novo.</p>
              <input className="pix-code" type="email" value={emailInput} placeholder="seuemail@exemplo.com" aria-label="E-mail para o Pix" onChange={e => { setEmailInput(e.target.value); setEmailError(null); }} />
              {emailError && <p className="pix-error">{emailError}</p>}
              <button type="button" className="pix-copy-btn" onClick={saveEmail}>Continuar</button>
            </Card>
          )}
          {savedEmail && (
          <Card className="pix-card glass-panel shadow-sm">
            {!pix && (
              <div className="pix-loading"><Loader2 size={22} className="spin" /> Gerando cobrança...</div>
            )}
            {pix && !pix.ok && (
              <p className="pix-error">{PIX_ERRORS[pix.error] ?? 'Não foi possível gerar a cobrança Pix.'}</p>
            )}
            {pix && pix.ok && (
              <>
                {amountLabel && <p className="pix-amount">{amountLabel}</p>}
                {planLabel && <p className="pix-hint">Tempo de vida da sala: <strong>{planLabel}</strong></p>}
                {qrUrl ? (
                  <img className="pix-qr" src={qrUrl} alt="QR code para pagamento via Pix" width={220} height={220} />
                ) : (
                  <div className="pix-loading"><Loader2 size={22} className="spin" /> Gerando QR code...</div>
                )}
                <p className="pix-hint">Escaneie o QR code no app do seu banco ou use o código abaixo.</p>
                <div className="pix-copy-row">
                  <input className="pix-code" value={pix.brCode} readOnly onFocus={e => e.currentTarget.select()} aria-label="Pix copia e cola" />
                  <button type="button" className="pix-copy-btn" onClick={copyPixCode}>
                    {copied ? <CheckCircle size={16} /> : <Copy size={16} />}
                    {copied ? 'Copiado' : 'Copiar'}
                  </button>
                </div>
                <p className="pix-key">Chave Pix: <strong>{pix.key}</strong> · {pix.merchantName}</p>
              </>
            )}
          </Card>
          )}
          {paidConfirmed && (
            <div className="pix-paid" role="status">
              <CheckCircle size={22} className="icon-success" />
              <div>
                <strong>Pagamento confirmado</strong>
                <p>Recebemos o Pix desta sala. Não é preciso enviar o comprovante.</p>
              </div>
            </div>
          )}
        </section>

        {!paidConfirmed && (
        <section className="upload-section">
          <h3 className="section-title"><Receipt size={16} /> 2. Comprovante de pagamento</h3>
          <p className="upload-desc">Print ou foto do comprovante do Pix (valor, data e destinatário visíveis).</p>
          <div className="input-group">
            <label className="amount-label" htmlFor="paid-amount">Valor pago (R$) {expectedAmount && <span>· esperado {brl(expectedAmount)}</span>}</label>
            <input
              id="paid-amount"
              className="amount-input"
              inputMode="decimal"
              placeholder={expectedAmount ? expectedAmount.replace('.', ',') : '0,00'}
              value={paidAmount}
              onChange={e => setPaidAmount(e.target.value)}
            />
            {paidAmount.trim() !== '' && !amountMatches && (
              <p className="amount-warn">O valor não confere com o valor da sala.</p>
            )}
          </div>
          <input ref={proofInputRef} type="file" accept="image/*" hidden onChange={e => pickImage(e.target.files?.[0], 1200, setPaymentProof)} />
          <div className={`upload-box ${paymentProof ? 'has-file' : ''}`} onClick={() => proofInputRef.current?.click()}>
            {paymentProof ? (
              <div className="file-preview"><CheckCircle size={20} className="icon-success" /><span>Comprovante anexado</span></div>
            ) : (
              <><Camera size={32} className="upload-icon" /><span>Tirar ou anexar comprovante</span></>
            )}
          </div>
          <label className="paid-field">
            <span>Valor pago no comprovante</span>
            <input
              className="paid-input"
              inputMode="decimal"
              placeholder={amountLabel ? amountLabel.replace('R$ ', '') : '0,00'}
              value={paidAmount}
              onChange={e => setPaidAmount(e.target.value)}
            />
          </label>
        </section>
        )}

        <section className="upload-section">
          <h3 className="section-title">{t('profile.upload_id', 'Documento de Identidade')}</h3>
          <p className="upload-desc">Foto nítida do RG, CNH ou Passaporte do proprietário.</p>
          <input ref={idInputRef} type="file" accept="image/*" hidden onChange={e => pickImage(e.target.files?.[0], 1000, setIdPhoto)} />
          <div className={`upload-box ${idPhoto ? 'has-file' : ''}`} onClick={() => idInputRef.current?.click()}>
            {idPhoto ? (
              <div className="file-preview"><CheckCircle size={20} className="icon-success" /><span>Documento anexado</span></div>
            ) : (
              <><Camera size={32} className="upload-icon" /><span>Tirar ou anexar foto</span></>
            )}
          </div>
        </section>

        <div className="submission-actions">
          {submitError && <p className="submit-error" role="alert">{submitError}</p>}
          <Button
            onClick={handleSubmit}
            fluid
            disabled={!idPhoto || (!paidConfirmed && (!paymentProof || !paidAmount.trim())) || isSubmitting}
            className="submit-btn"
          >
            {isSubmitting ? <><Loader2 size={20} className="spin" /> Enviando...</> : 'Enviar para verificação'}
          </Button>
          <p className="security-note">Seus dados são usados apenas para conferir o pagamento e a titularidade da sala.</p>
        </div>
      </div>

      <style>{`
        .verification-screen { min-height: 100dvh; background: var(--pv-bg); color: var(--pv-text); padding-bottom: 40px; font-family: 'Nunito', sans-serif; }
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
        .section-title { display: flex; align-items: center; gap: 6px; font-size: 0.9rem; color: var(--primary-dark); font-weight: 800; margin: 0 0 2px 5px; }
        .upload-desc { font-size: 0.75rem; color: #777; margin: 0 0 5px 5px; line-height: 1.4; }

        .pix-card { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 18px; border-radius: 24px; background: white; text-align: center; }
        .pix-loading { display: flex; align-items: center; gap: 8px; color: var(--text-secondary); font-size: 0.85rem; padding: 20px 0; }
        .pix-error { color: #e67e22; font-size: 0.85rem; font-weight: 600; margin: 8px 0; }
        .pix-amount { margin: 0; font-size: 1.4rem; font-weight: 800; color: var(--primary-dark); }
        .pix-qr { width: 220px; height: 220px; border-radius: 12px; background: white; }
        .pix-hint { margin: 0; font-size: 0.75rem; color: #777; }
        .pix-copy-row { width: 100%; display: flex; gap: 8px; align-items: stretch; }
        .pix-code { flex: 1; min-width: 0; border: 1px solid #ddd; border-radius: 12px; padding: 8px 10px; font-size: 0.7rem; color: #555; background: #fafafa; }
        .pix-copy-btn { display: flex; align-items: center; gap: 6px; border: none; border-radius: 12px; padding: 0 12px; background: var(--pv-accent); color: #fff; font-weight: 700; font-size: 0.8rem; cursor: pointer; }
        .pix-key { margin: 0; font-size: 0.75rem; color: #777; word-break: break-all; }
        .pix-paid { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-radius: 20px; background: rgba(6, 214, 160, 0.1); border: 1px solid #06D6A0; color: var(--pv-text); }
        .pix-paid strong { font-size: 0.95rem; color: var(--primary-dark); }
        .pix-paid p { margin: 2px 0 0; font-size: 0.8rem; color: var(--pv-sub); }

        .upload-box {
          height: 120px; background: var(--pv-card); border: 2px dashed var(--pv-accent-light); border-radius: 24px;
          display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 12px; color: #999; cursor: pointer; transition: all 0.2s;
        }
        .upload-box:hover { border-color: var(--primary-color); background: rgba(138, 136, 251, 0.02); }
        .upload-box.has-file { border-style: solid; border-color: #06D6A0; background: rgba(6, 214, 160, 0.05); color: #06D6A0; }
        .upload-icon { opacity: 0.5; }
        .upload-box span { font-size: 0.85rem; font-weight: 700; }

        .paid-field { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
        .paid-field span { font-size: 0.85rem; font-weight: 700; color: var(--primary-dark); margin-left: 5px; }
        .paid-input { border: 1px solid #ddd; border-radius: 16px; padding: 12px 14px; font-size: 1rem; background: white; font-variant-numeric: tabular-nums; }
        .submit-error { color: #d35400; font-size: 0.85rem; font-weight: 700; margin: 0 0 12px; line-height: 1.4; }
        .file-preview { display: flex; align-items: center; gap: 8px; font-weight: 800; color: #06D6A0; }

        .submission-actions { margin-top: 10px; text-align: center; }
        .verification-screen .info-card, .verification-screen .pix-card { background: var(--pv-card); }
        .verification-screen .info-text h3, .verification-screen .section-title { color: var(--pv-text); }
        .verification-screen .upload-desc, .verification-screen .pix-hint, .verification-screen .pix-key, .verification-screen .security-note { color: var(--pv-sub); }
        .verification-screen .paid-input, .verification-screen .pix-code { background: var(--pv-input-bg); color: var(--pv-text); border-color: var(--pv-accent-light); }
        .security-note { font-size: 0.7rem; color: #999; margin-top: 15px; font-weight: 500; }

        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

        .shadow-glow { box-shadow: 0 10px 30px rgba(138, 136, 251, 0.2); }
        .icon-danger { color: #e74c3c; flex-shrink: 0; }
        .icon-success { color: #06D6A0; }
        .amount-label { font-size: 0.85rem; font-weight: 700; color: #666; margin-left: 5px; }
        .amount-label span { font-weight: 600; color: #999; }
        .amount-input { height: 48px; border-radius: 16px; border: 2px solid #eee; padding: 0 14px; font-size: 1rem; font-weight: 700; color: var(--primary-dark); background: white; }
        .amount-input:focus { outline: none; border-color: var(--primary-color); }
        .amount-warn { margin: 0 0 0 5px; font-size: 0.75rem; font-weight: 700; color: #e67e22; }
      `}</style>
    </div>
  );
};
