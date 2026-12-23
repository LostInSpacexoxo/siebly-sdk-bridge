// Inputs are the REST responses exposed by each pinned SDK, before normalization.
const wrapped = (data) => ({ code: '200000', data });
const ok = (data) => ({ status: 'ok', data });
const bit = (data) => ({ code: '00000', data });
const by = (result) => ({ retCode: 0, result });
const kr = (result) => ({ error: [], result });
const time = 1700000000000;
const contract = 'ETH_USDT',
  symbol = 'ETHUSDT';
const gOrder = {
  contract,
  size: 3,
  left: 2,
  id: 22,
  text: 'desk-p',
  price: '100',
  create_time: time / 1000,
  is_reduce_only: true,
};
const kuOrder = {
  id: '22',
  symbol: 'ETHUSDTM',
  clientOid: 'desk-p',
  side: 'buy',
  type: 'limit',
  price: '100',
  size: 3,
  dealSize: 1,
  reduceOnly: true,
  createdAt: time,
  settleCurrency: 'USDT',
};
const hOrder = {
  symbol: 'ETH',
  contract_code: 'ETH-USDT',
  order_id_str: '22',
  client_order_id: null,
  direction: 'buy',
  volume: 3,
  trade_volume: 1,
  price: 100,
  order_price_type: 'limit',
  reduce_only: 1,
  created_at: time,
};
const biOrder = {
  symbol,
  orderId: 22,
  clientOrderId: 'desk-p',
  price: '100',
  origQty: '3',
  executedQty: '1',
  side: 'BUY',
  type: 'LIMIT',
  time,
  reduceOnly: true,
};
const byOrder = {
  symbol,
  orderId: '22',
  orderLinkId: 'desk-p',
  side: 'Buy',
  orderType: 'Limit',
  price: '100',
  qty: '3',
  cumExecQty: '1',
  reduceOnly: true,
  createdTime: String(time),
};
const okOrder = {
  instId: 'ETH-USDT-SWAP',
  ordId: '22',
  clOrdId: 'desk-p',
  side: 'buy',
  ordType: 'limit',
  px: '100',
  sz: '3',
  accFillSz: '1',
  reduceOnly: 'true',
  cTime: String(time),
};
const bgOrder = {
  symbol,
  orderId: '22',
  clientOid: 'desk-p',
  side: 'buy',
  orderType: 'limit',
  price: '100',
  priceAvg: '100',
  size: '3',
  baseVolume: '1',
  reduceOnly: 'YES',
  cTime: String(time),
};
const bInfo = {
  symbol,
  status: 'TRADING',
  baseAsset: 'ETH',
  quoteAsset: 'USDT',
  filters: [
    { filterType: 'PRICE_FILTER', tickSize: '0.1' },
    { filterType: 'LOT_SIZE', minQty: '0.01', stepSize: '0.01' },
    { filterType: 'MIN_NOTIONAL', minNotional: '5' },
  ],
};
const byInfo = {
  symbol,
  baseCoin: 'ETH',
  quoteCoin: 'USDT',
  status: 'Trading',
  priceFilter: { tickSize: '0.1' },
  lotSizeFilter: {
    basePrecision: '0.01',
    minOrderQty: '0.01',
    minOrderAmt: '5',
    qtyStep: '0.01',
    minNotionalValue: '5',
  },
};
const okInfo = {
  instId: 'ETH-USDT',
  state: 'live',
  baseCcy: 'ETH',
  quoteCcy: 'USDT',
  tickSz: '0.1',
  lotSz: '0.01',
  minSz: '0.01',
};
const publicGlobal = {
  instrument_name: 'ETH_USDC-PERPETUAL',
  base_currency: 'ETH',
  instrument_type: 'linear',
  settlement_currency: 'USDC',
  settlement_period: 'perpetual',
  is_active: true,
  contract_size: 0.01,
  min_trade_amount: 0.01,
  tick_size: 0.1,
};
export const cases = {
  gateio: {
    clients: [
      {
        getSpotCurrencyPairs: [
          {
            id: contract,
            base: 'ETH',
            quote: 'USDT',
            precision: 1,
            amount_precision: 2,
            trade_status: 'tradable',
          },
        ],
        getSpotTicker: [{ currency_pair: contract, highest_bid: '99', lowest_ask: '101' }],
        getFuturesContracts: [
          {
            type: 'direct',
            name: contract,
            mark_price: '100',
            order_price_round: '0.1',
            quanto_multiplier: '0.1',
            order_size_min: 1,
          },
        ],
        getSpotAccounts: [{ currency: 'ETH', available: '0.8', locked: '0.2' }],
        getFuturesAccount: { currency: 'USDT', total: '100', available: '70' },
        getFuturesPositions: [{ contract, size: 2, entry_price: '90', unrealised_pnl: '2', leverage: '3' }],
        getSpotOpenOrders: [
          {
            currency_pair: contract,
            total: 1,
            orders: [
              {
                id: '11',
                text: 'desk-s',
                currency_pair: contract,
                type: 'limit',
                side: 'buy',
                price: '100',
                amount: '3',
                left: '2',
                create_time_ms: time,
              },
            ],
          },
        ],
        getFuturesOrders: [gOrder],
        cancelSpotOrder: { id: '11' },
        cancelFuturesOrder: { id: 22 },
      },
    ],
    cancel: ['cancelSpotOrder', 'cancelFuturesOrder'],
    baseSize: '0.2',
  },
  kucoin: {
    clients: [
      {
        getSymbols: wrapped([
          {
            enableTrading: true,
            symbol: 'ETH-USDT',
            baseCurrency: 'ETH',
            quoteCurrency: 'USDT',
            priceIncrement: '0.1',
            baseIncrement: '0.01',
          },
        ]),
        getTickers: wrapped({ ticker: [{ symbol: 'ETH-USDT', buy: '99', sell: '101' }] }),
        getBalances: wrapped([{ type: 'trade', currency: 'ETH', available: '0.8', holds: '0.2' }]),
        getHFActiveSymbols: wrapped({ symbols: ['ETH-USDT'] }),
        getHFActiveOrdersPaginated: wrapped({ items: [{ ...kuOrder, id: '11', symbol: 'ETH-USDT' }] }),
        cancelHFOrder: wrapped({ orderId: '11' }),
      },
      {
        getSymbols: wrapped([
          {
            symbol: 'ETHUSDTM',
            settleCurrency: 'USDT',
            baseCurrency: 'ETH',
            quoteCurrency: 'USDT',
            markPrice: 100,
            tickSize: 0.1,
            lotSize: 1,
            multiplier: 0.1,
          },
        ]),
        getBalance: wrapped({ currency: 'USDT', availableBalance: 70, accountEquity: 102, unrealisedPNL: 2 }),
        getPositions: wrapped([
          {
            symbol: 'ETHUSDTM',
            currentQty: 2,
            avgEntryPrice: 90,
            unrealisedPnl: 2,
            leverage: 3,
            marginMode: 'CROSS',
          },
        ]),
        getOrders: wrapped({ items: [kuOrder] }),
        cancelOrderById: wrapped({ cancelledOrderIds: ['22'] }),
      },
    ],
    cancel: ['cancelHFOrder', 'cancelOrderById'],
    baseSize: '0.2',
  },
  coinbase: {
    clients: [
      {
        getPublicProducts: {
          products: [
            {
              product_id: 'ETH-USD',
              base_currency_id: 'ETH',
              quote_currency_id: 'USD',
              mid_market_price: '100',
              price_increment: '0.1',
              base_increment: '0.01',
            },
          ],
        },
        getAccounts: {
          accounts: [{ currency: 'ETH', available_balance: { value: '0.8' }, hold: { value: '0.2' } }],
          has_next: false,
        },
        getOrders: {
          orders: [
            {
              order_id: '11',
              product_id: 'ETH-USD',
              order_configuration: { limit_limit_gtc: { limit_price: '100', base_size: '3' } },
              order_type: 'LIMIT',
              side: 'BUY',
              filled_size: '1',
              created_time: new Date(time).toISOString(),
            },
          ],
        },
        cancelOrders: { results: [{ success: true, order_id: '11' }] },
      },
      {
        getInstruments: [publicGlobal],
        getBookSummaryByCurrency: [{ instrument_name: publicGlobal.instrument_name, mark_price: 100 }],
        getAccountSummary: { balance: 100, available_funds: 70 },
        getPositions: [
          {
            instrument_name: publicGlobal.instrument_name,
            direction: 'buy',
            size_currency: 0.02,
            average_price: 90,
            floating_profit_loss: 0.2,
          },
        ],
        getOpenOrdersByCurrency: [
          {
            instrument_name: publicGlobal.instrument_name,
            order_id: '22',
            direction: 'buy',
            label: 'desk-p',
            order_type: 'limit',
            amount: 0.03,
            filled_amount: 0.01,
            reduce_only: true,
            price: 100,
            creation_timestamp: time,
          },
        ],
        cancelOrder: { order_id: '22' },
      },
    ],
    cancel: ['cancelOrders', 'cancelOrder'],
    baseSize: '0.02',
  },
  hyperliquid: {
    clients: [
      {
        getSpotAssetContexts: [
          {
            tokens: [
              { index: 0, name: 'USDC', szDecimals: 2 },
              { index: 1, name: 'ETH', szDecimals: 3 },
            ],
            universe: [{ index: 1, name: '@1', tokens: [1, 0] }],
          },
          [{ coin: '@1', midPx: '100' }],
        ],
        getPerpAssetContexts: [{ universe: [{ name: 'ETH', szDecimals: 2 }] }, [{ markPx: '100' }]],
        getUserAbstraction: 'default',
        getBalances: {
          spot: { balances: [{ coin: 'ETH', total: '1', hold: '0.2' }] },
          perp: {
            assetPositions: [
              {
                position: {
                  coin: 'ETH',
                  szi: '2',
                  entryPx: '90',
                  unrealizedPnl: '20',
                  leverage: { value: 3 },
                },
              },
            ],
            withdrawable: '70',
            marginSummary: { accountValue: '120' },
          },
        },
        getFrontendOpenOrders: [
          {
            coin: '@1',
            oid: 11,
            side: 'B',
            orderType: 'Limit',
            limitPx: '100',
            origSz: '3',
            sz: '2',
            timestamp: time,
          },
          {
            coin: 'ETH',
            oid: 22,
            side: 'A',
            orderType: 'Limit',
            limitPx: '100',
            origSz: '3',
            sz: '2',
            reduceOnly: true,
            timestamp: time,
          },
        ],
        cancelOrders: { status: 'ok', response: { data: { statuses: ['success'] } } },
      },
    ],
    cancel: ['cancelOrders', 'cancelOrders'],
    baseSize: '2',
  },
  kraken: {
    clients: [
      {
        getAssetPairs: kr({
          XETHZUSD: {
            altname: 'ETHUSD',
            wsname: 'ETH/USD',
            lot_decimals: 2,
            tick_size: '0.1',
            ordermin: '0.01',
          },
        }),
        getTicker: kr({ XETHZUSD: { a: ['101'], b: ['99'] } }),
        getExtendedBalance: kr({ XETH: { balance: '1', hold_trade: '0.2' } }),
        getOpenOrders: kr({
          open: {
            11: {
              descr: { pair: 'ETHUSD', type: 'buy', ordertype: 'limit', price: '100' },
              vol: '3',
              vol_exec: '1',
              opentm: time / 1000,
            },
          },
        }),
        cancelOrder: kr({ count: 1 }),
      },
      {
        getInstruments: {
          instruments: [
            {
              symbol: 'PF_ETHUSD',
              tradeable: true,
              base: 'ETH',
              quote: 'USD',
              tickSize: 0.1,
              contractSize: 1,
              contractValueTradePrecision: 2,
            },
          ],
        },
        getTickers: { tickers: [{ symbol: 'PF_ETHUSD', tag: 'perpetual', markPrice: 100, pair: 'ETH:USD' }] },
        getAccounts: { accounts: { flex: { currencies: { USD: { quantity: 100 } } } } },
        getOpenPositions: { openPositions: [{ symbol: 'PF_ETHUSD', side: 'long', size: 2, price: 90 }] },
        getOpenOrders: {
          openOrders: [
            {
              symbol: 'PF_ETHUSD',
              order_id: '22',
              side: 'buy',
              orderType: 'lmt',
              limitPrice: 100,
              filledSize: 1,
              unfilledSize: 2,
              reduceOnly: true,
              receivedTime: time,
            },
          ],
        },
        cancelOrder: { cancelStatus: { status: 'cancelled' } },
      },
    ],
    cancel: ['cancelOrder', 'cancelOrder'],
    baseSize: '2',
  },
  htx: {
    clients: [
      {
        getMarketSymbolsSettings: ok([
          { symbol: 'ethusdt', bc: 'eth', qc: 'usdt', state: 'online', pp: 1, ap: 2, minov: 5 },
        ]),
        getTickers: ok([{ symbol: 'ethusdt', bid: 99, ask: 101 }]),
        getAccounts: ok([{ id: 1, type: 'spot', state: 'working' }]),
        getAccountBalance: ok({ list: [{ currency: 'eth', type: 'trade', balance: '1' }] }),
        getOpenOrders: ok([
          {
            id: 11,
            symbol: 'ethusdt',
            type: 'buy-limit',
            price: '100',
            amount: '3',
            'filled-amount': '1',
            'created-at': time,
          },
        ]),
        cancelOrderById: ok('11'),
      },
      {
        getLinearSwapContractInfo: ok([
          {
            contract_status: 1,
            symbol: 'ETH',
            contract_code: 'ETH-USDT',
            contract_size: 0.1,
            price_tick: 0.1,
          },
        ]),
        getLinearSwapTickers: { ticks: [{ contract_code: 'ETH-USDT', bid: [99, 5], ask: [101, 3] }] },
        getLinearSwapIsolatedAccountInfo: ok([]),
        getLinearSwapIsolatedPositions: ok([]),
        getLinearSwapIsolatedOpenOrders: ok({ orders: [] }),
        getLinearSwapCrossAccountInfo: ok([
          { margin_asset: 'USDT', withdraw_available: 70, margin_static: 100 },
        ]),
        getLinearSwapCrossPositions: ok([
          {
            contract_code: 'ETH-USDT',
            direction: 'buy',
            volume: 2,
            cost_open: 90,
            profit_unreal: 2,
            lever_rate: 3,
            position_mode: 'single_side',
          },
        ]),
        getLinearSwapCrossOpenOrders: ok({ orders: [hOrder] }),
        cancelLinearSwapCrossOrder: ok({ successes: '22' }),
      },
    ],
    cancel: ['cancelOrderById', 'cancelLinearSwapCrossOrder'],
    baseSize: '0.2',
  },
  binance: {
    clients: [
      {
        getExchangeInfo: { symbols: [bInfo] },
        getSymbolOrderBookTicker: [{ symbol, bidPrice: '99', askPrice: '101' }],
        getAccountInformation: { balances: [{ asset: 'ETH', free: '0.8', locked: '0.2' }] },
        getOpenOrders: [{ ...biOrder, orderId: 11 }],
        cancelOrder: { orderId: 11 },
      },
      {
        getExchangeInfo: { symbols: [{ ...bInfo, marginAsset: 'USDT', contractType: 'PERPETUAL' }] },
        getMarkPrice: [{ symbol, markPrice: '100' }],
        getBalanceV3: [{ asset: 'USDT', balance: '100', availableBalance: '70' }],
        getFuturesSymbolConfig: [{ symbol, leverage: 3 }],
        getPositionsV3: [
          {
            symbol,
            marginAsset: 'USDT',
            positionAmt: '2',
            entryPrice: '90',
            unRealizedProfit: '20',
            positionSide: 'BOTH',
          },
        ],
        getAllOpenOrders: [biOrder],
        cancelOrder: { orderId: 22 },
      },
    ],
    cancel: ['cancelOrder', 'cancelOrder'],
    baseSize: '2',
  },
  bybit: {
    clients: [
      {
        getInstrumentsInfo: (o) =>
          by({ list: [{ ...byInfo, contractType: 'LinearPerpetual', settleCoin: 'USDT' }] }),
        getTickers: by({ list: [{ symbol, markPrice: '100', bid1Price: '99', ask1Price: '101' }] }),
        getWalletBalance: by({ list: [{ coin: [{ coin: 'ETH', walletBalance: '1', locked: '0.2' }] }] }),
        getPositionInfo: by({
          list: [{ symbol, size: '2', side: 'Buy', avgPrice: '90', unrealisedPnl: '20', positionIdx: 1 }],
        }),
        getActiveOrders: (o) => by({ list: [{ ...byOrder, orderId: o.category === 'spot' ? '11' : '22' }] }),
        cancelOrder: (o) => by({ orderId: o.orderId }),
      },
    ],
    cancel: ['cancelOrder', 'cancelOrder'],
    baseSize: '2',
  },
  okx: {
    clients: [
      {
        getInstruments: (o) =>
          o.instType === 'SPOT'
            ? [okInfo]
            : [
                {
                  ...okInfo,
                  instId: 'ETH-USDT-SWAP',
                  ctValCcy: 'ETH',
                  settleCcy: 'USDT',
                  ctType: 'linear',
                  ctMult: '1',
                  ctVal: '0.1',
                },
              ],
        getTickers: [{ instId: 'ETH-USDT', bidPx: '99', askPx: '101' }],
        getMarkPrice: [{ instId: 'ETH-USDT-SWAP', markPx: '100' }],
        getBalance: [{ details: [{ ccy: 'ETH', availBal: '0.8', cashBal: '1' }] }],
        getPositions: [
          { instId: 'ETH-USDT-SWAP', pos: '2', posSide: 'net', avgPx: '90', upl: '2', mgnMode: 'isolated' },
        ],
        getOrderList: (o) =>
          o.instType === 'SPOT' ? [{ ...okOrder, instId: 'ETH-USDT', ordId: '11' }] : [okOrder],
        cancelOrder: (o) => [{ sCode: '0', ordId: o.ordId }],
      },
    ],
    cancel: ['cancelOrder', 'cancelOrder'],
    baseSize: '0.2',
  },
  bitget: {
    clients: [
      {
        getSpotSymbolInfo: bit([
          {
            symbol,
            baseCoin: 'ETH',
            quoteCoin: 'USDT',
            status: 'online',
            pricePrecision: '1',
            quantityPrecision: '2',
          },
        ]),
        getFuturesContractConfig: bit([
          {
            symbol,
            baseCoin: 'ETH',
            quoteCoin: 'USDT',
            symbolType: 'perpetual',
            symbolStatus: 'normal',
            priceEndStep: '1',
            pricePlace: '1',
            sizeMultiplier: '0.01',
            minTradeNum: '0.01',
          },
        ]),
        getSpotTicker: bit([{ symbol, bidPr: '99', askPr: '101' }]),
        getFuturesAllTickers: bit([{ symbol, markPrice: '100' }]),
        getSpotAccountAssets: bit([{ coin: 'ETH', available: '0.8', frozen: '0.1', locked: '0.1' }]),
        getFuturesAccountAssets: bit([
          { marginCoin: 'USDT', available: '70', accountEquity: '120', unrealizedPL: '20' },
        ]),
        getFuturesPositions: bit([
          {
            symbol,
            holdSide: 'long',
            total: '2',
            openPriceAvg: '90',
            unrealizedPL: '20',
            marginMode: 'crossed',
            posMode: 'one_way_mode',
          },
        ]),
        getSpotOpenOrders: bit([{ ...bgOrder, orderId: '11' }]),
        getFuturesOpenOrders: ({ status }) =>
          bit({ entrustedList: status === 'partially_filled' ? [bgOrder] : null }),
        spotCancelOrder: bit({ orderId: '11' }),
        futuresCancelOrder: bit({ orderId: '22' }),
      },
    ],
    cancel: ['spotCancelOrder', 'futuresCancelOrder'],
    baseSize: '2',
  },
};
