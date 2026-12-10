/*
 * Static, self-contained checkout page for the backend payment flow.
 *
 * Nothing from the request or the order is interpolated into this document.
 * The browser reads orderId from the query string and fetches the public,
 * PII-free order summary from /api/payments/order/:orderId.
 */

const CHECKOUT_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Infotray Checkout</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: #0b1020;
    color: #e8ecf8;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  }
  main {
    width: 100%;
    max-width: 420px;
    background: #151b31;
    border: 1px solid #26304f;
    border-radius: 16px;
    padding: 28px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
  }
  .brand { font-size: 13px; letter-spacing: 0.16em; text-transform: uppercase; color: #8ea2ff; font-weight: 600; }
  h1 { margin: 10px 0 6px; font-size: 24px; line-height: 1.2; }
  .lead { margin: 0 0 20px; color: #aab4d4; font-size: 14px; }
  dl { margin: 0; display: grid; grid-template-columns: 1fr auto; gap: 10px 16px; font-size: 14px; }
  dt { color: #aab4d4; }
  dd { margin: 0; text-align: right; font-weight: 600; }
  #card { border-top: 1px solid #26304f; padding-top: 18px; margin-top: 18px; }
  #message { min-height: 20px; margin: 18px 0 12px; font-size: 14px; color: #d7defa; }
  #message.error { color: #ff9b9b; }
  #message.success { color: #8ef0b0; }
  button {
    width: 100%;
    border: 0;
    border-radius: 10px;
    padding: 13px 16px;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
    background: #5b7cfa;
    color: #ffffff;
    margin-top: 10px;
  }
  button.secondary { background: #2a3558; }
  button:disabled { opacity: 0.55; cursor: default; }
  .fine { margin: 18px 0 0; font-size: 12px; color: #7c87a8; line-height: 1.5; }
</style>
</head>
<body>
<main>
  <div class="brand">Infotray</div>
  <h1>Secure checkout</h1>
  <p class="lead">Infotray Pro lifetime license</p>
  <section id="card" hidden>
    <dl>
      <dt>Plan</dt><dd id="plan">-</dd>
      <dt>Amount</dt><dd id="amount">-</dd>
      <dt>Status</dt><dd id="status">-</dd>
    </dl>
    <div id="message" role="status" aria-live="polite"></div>
    <button id="pay" type="button" hidden>Pay with Razorpay</button>
    <button id="mockPay" type="button" class="secondary" hidden>Test pay (mock mode)</button>
  </section>
  <div id="boot-message" role="status" aria-live="polite"></div>
  <p class="fine">Payments are processed by Razorpay. Card details are never sent to or stored by Infotray.</p>
</main>
<script src="https://checkout.razorpay.com/v1/checkout.js" defer></script>
<script>
(function () {
  'use strict';

  var messageEl = document.getElementById('message');
  var bootEl = document.getElementById('boot-message');
  var card = document.getElementById('card');
  var planEl = document.getElementById('plan');
  var amountEl = document.getElementById('amount');
  var statusEl = document.getElementById('status');
  var payButton = document.getElementById('pay');
  var mockButton = document.getElementById('mockPay');
  var params = new URLSearchParams(window.location.search);
  var orderId = (params.get('orderId') || '').trim();
  var pollTimer = null;
  var busy = false;

  function setMessage(text, kind) {
    messageEl.textContent = text || '';
    messageEl.className = kind || '';
  }

  function setBootMessage(text, kind) {
    bootEl.textContent = text || '';
    bootEl.className = kind || '';
  }

  function setBusy(value) {
    busy = value;
    payButton.disabled = value;
    mockButton.disabled = value;
  }

  function formatAmount(order) {
    var amount = Number(order.amount);
    var currency = order.currency || 'INR';
    if (!isFinite(amount)) return currency;
    return (amount / 100).toFixed(2) + ' ' + currency;
  }

  function parseResponse(response) {
    return response.json().then(function (body) {
      return { ok: response.ok, status: response.status, body: body };
    }).catch(function () {
      return { ok: false, status: response.status, body: null };
    });
  }

  function requestOrder() {
    return fetch('/api/payments/order/' + encodeURIComponent(orderId), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    }).then(parseResponse).then(function (result) {
      if (!result.ok) {
        var detail = result.body && result.body.error && result.body.error.message;
        throw new Error(detail || 'This order could not be found.');
      }
      return result.body;
    });
  }

  function terminalText(status) {
    if (status === 'paid') return 'Payment complete. Pro is active. You can close this window.';
    if (status === 'failed') return 'This payment failed. Start a new checkout from the Infotray extension.';
    if (status === 'cancelled') return 'This order was cancelled. Start a new checkout from the Infotray extension.';
    if (status === 'refunded') return 'This order was refunded. Start a new checkout if you want Pro again.';
    return '';
  }

  function render(order) {
    card.hidden = false;
    planEl.textContent = order.planLabel || order.plan || 'Pro';
    amountEl.textContent = formatAmount(order);
    statusEl.textContent = order.status || 'created';

    var terminal = terminalText(order.status);
    if (terminal) {
      setMessage(terminal, order.status === 'paid' ? 'success' : 'error');
      payButton.hidden = true;
      mockButton.hidden = true;
      return;
    }

    if (order.status === 'created' && order.mode === 'mock') {
      mockButton.hidden = false;
      setMessage('Mock mode: no real payment will be taken.');
      return;
    }

    if (order.status === 'created' && order.mode === 'live' && order.keyId) {
      payButton.hidden = false;
      setMessage('Ready to pay.');
      return;
    }

    if (order.status === 'created') {
      setMessage('Checkout is not available for this order right now.', 'error');
      return;
    }

    setMessage('Waiting for the payment to finish...');
  }

  function poll(attempt) {
    if (pollTimer) clearTimeout(pollTimer);
    var tries = attempt || 0;
    requestOrder().then(function (order) {
      render(order);
      if (order.status === 'paid') {
        setMessage('Payment complete. Pro is active. You can close this window.', 'success');
        return;
      }
      if (order.status === 'failed' || order.status === 'cancelled' || order.status === 'refunded') {
        return;
      }
      if (tries < 20) {
        pollTimer = setTimeout(function () { poll(tries + 1); }, 1500);
      }
    }).catch(function (error) {
      setMessage(error.message || 'Could not check the order status.', 'error');
    });
  }

  function confirmPayment(response) {
    if (!response || !response.razorpay_order_id || !response.razorpay_payment_id || !response.razorpay_signature) {
      setMessage('The payment response was incomplete. If money was deducted, contact support.', 'error');
      return;
    }
    setBusy(true);
    setMessage('Confirming payment...');
    fetch('/api/payments/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        orderId: orderId,
        razorpay_order_id: response.razorpay_order_id,
        razorpay_payment_id: response.razorpay_payment_id,
        razorpay_signature: response.razorpay_signature
      })
    }).then(parseResponse).then(function (result) {
      if (!result.ok) {
        var detail = result.body && result.body.error && result.body.error.message;
        throw new Error(detail || 'Payment confirmation failed.');
      }
      setMessage('Payment confirmed. Checking order status...');
      poll(0);
    }).catch(function (error) {
      setBusy(false);
      setMessage(error.message || 'Payment confirmation failed.', 'error');
    });
  }

  function openRazorpay(order) {
    if (typeof window.Razorpay !== 'function') {
      setMessage('Razorpay checkout is still loading. Please try again.', 'error');
      return;
    }
    var checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency || 'INR',
      name: 'Infotray',
      description: 'Infotray Pro lifetime',
      handler: confirmPayment,
      theme: { color: '#5b7cfa' },
      modal: {
        ondismiss: function () {
          if (!busy) setMessage('Payment window closed. You can try again.');
        }
      }
    });
    checkout.on('payment.failed', function () {
      setMessage('Payment failed. You can try again.', 'error');
    });
    checkout.open();
  }

  payButton.addEventListener('click', function () {
    if (busy) return;
    requestOrder().then(function (order) {
      if (order.status !== 'created' || order.mode !== 'live' || !order.keyId) {
        render(order);
        return;
      }
      openRazorpay(order);
    }).catch(function (error) {
      setMessage(error.message || 'Could not load this order.', 'error');
    });
  });

  mockButton.addEventListener('click', function () {
    if (busy) return;
    setBusy(true);
    setMessage('Completing test payment...');
    fetch('/api/payments/mock-confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ orderId: orderId })
    }).then(parseResponse).then(function (result) {
      if (!result.ok) {
        var detail = result.body && result.body.error && result.body.error.message;
        throw new Error(detail || 'Test payment failed.');
      }
      setMessage('Test payment confirmed. Checking order status...');
      poll(0);
    }).catch(function (error) {
      setBusy(false);
      setMessage(error.message || 'Test payment failed.', 'error');
    });
  });

  if (!orderId) {
    setBootMessage('Missing order. Open the checkout link from the Infotray extension.', 'error');
    return;
  }

  setBootMessage('Loading order...');
  requestOrder().then(function (order) {
    setBootMessage('');
    render(order);
    if (order.status === 'processing') poll(0);
  }).catch(function (error) {
    setBootMessage(error.message || 'This order could not be found.', 'error');
  });
})();
</script>
</body>
</html>
`;

module.exports = { CHECKOUT_HTML };
