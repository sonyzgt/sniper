// Alamat & ABI dari docs:
//   Montra: https://montramarkets.xyz/docs/contracts (+ /api/config untuk factory & tier)
//   Pons:   https://docs.ponsfamily.com (v3 launchTokenInstant kalau wallet diizinkan, selain itu v2 launchAndBuy)

const PONS_TOKEN_PARAMS = {
  name: 'params', type: 'tuple', components: [
    { name: 'name', type: 'string' },
    { name: 'symbol', type: 'string' },
    { name: 'logo', type: 'string' },
    { name: 'description', type: 'string' },
    {
      name: 'socials', type: 'tuple', components: [
        { name: 'twitter', type: 'string' },
        { name: 'telegram', type: 'string' },
        { name: 'discord', type: 'string' },
        { name: 'website', type: 'string' },
        { name: 'farcaster', type: 'string' },
      ],
    },
    { name: 'creatorFeeRecipient', type: 'address' },
    { name: 'creatorTaxBps', type: 'uint16' },
    { name: 'buybackEnabled', type: 'bool' },
    { name: 'expectedEconomics', type: 'bytes32' },
    { name: 'salt', type: 'bytes32' },
  ],
};

export const PONS_ABI = [
  {
    type: 'function', name: 'launchTokenInstant', stateMutability: 'payable',
    inputs: [
      PONS_TOKEN_PARAMS,
      { name: 'launchConfigId', type: 'uint256' },
      { name: 'pairToken', type: 'address' },
      { name: 'devBuyQuote', type: 'uint256' },
      { name: 'minDevBuyOut', type: 'uint256' },
    ],
    outputs: [
      { name: 'token', type: 'address' },
      { name: 'positionId', type: 'uint256' },
    ],
  },
  { type: 'function', name: 'launchFee', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  {
    type: 'function', name: 'canLaunch', stateMutability: 'view',
    inputs: [{ name: 'launcher', type: 'address' }], outputs: [{ type: 'bool' }],
  },
  {
    type: 'function', name: 'previewLaunchEconomics', stateMutability: 'view',
    inputs: [{ name: 'launchConfigId', type: 'uint256' }, { name: 'pairToken', type: 'address' }],
    outputs: [{ type: 'bytes32' }],
  },
  {
    type: 'function', name: 'launchAndBuy', stateMutability: 'payable',
    inputs: [
      PONS_TOKEN_PARAMS,
      { name: 'launchConfigId', type: 'uint256' },
      { name: 'pairToken', type: 'address' },
      { name: 'quoteIn', type: 'uint256' },
      { name: 'minTokensOut', type: 'uint256' },
      { name: 'recipient', type: 'address' },
      { name: 'snipeTaxExemptions', type: 'address[]' },
    ],
    outputs: [
      { name: 'token', type: 'address' },
      { name: 'curve', type: 'address' },
      { name: 'tokensOut', type: 'uint256' },
    ],
  },
  {
    type: 'event', name: 'TokenLaunched',
    inputs: [
      { name: 'token', type: 'address', indexed: true },
      { name: 'curve', type: 'address', indexed: true },
      { name: 'deployer', type: 'address', indexed: true },
      { name: 'pairToken', type: 'address', indexed: false },
      { name: 'launchConfigId', type: 'uint256', indexed: false },
      { name: 'graduationThreshold', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event', name: 'TokenLaunchedInstant',
    inputs: [
      { name: 'token', type: 'address', indexed: true },
      { name: 'deployer', type: 'address', indexed: true },
      { name: 'pairToken', type: 'address', indexed: true },
      { name: 'launchConfigId', type: 'uint256', indexed: false },
      { name: 'positionId', type: 'uint256', indexed: false },
      { name: 'startTick', type: 'int24', indexed: false },
    ],
  },
  ...[
    ['LaunchFeeNotPaid', []], ['NativeValueMismatch', ['uint256', 'uint256']], ['ExemptionListTooLong', []], ['LaunchEconomicsMismatch', ['bytes32', 'bytes32']],
    ['LaunchConfigDisabled', []], ['InvalidLaunchConfigId', []], ['InvalidTokenParams', []],
    ['MetadataTooLong', []], ['PairTokenNotApproved', []], ['CreatorTaxTooHigh', []],
    ['CombinedFeeTooHigh', []], ['OpeningTickUnaligned', []], ['NotWhitelisted', []],
    ['NotApprovedLauncher', []], ['ZeroAddress', []], ['SlippageExceeded', ['uint256', 'uint256']],
  ].map(([name, types]) => ({ type: 'error', name, inputs: types.map((type) => ({ type })) })),
];

export const PLATFORMS = {
  montra: {
    label: 'Montra',
    currency: 'HYPE',
    chain: {
      id: 99901,
      name: 'Elysium',
      nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
      rpcUrls: { default: { http: ['https://rpc.montramarkets.xyz'] } },
    },
    tokenUrl: (token) => `https://montramarkets.xyz/token/${token.toLowerCase()}`,
    txUrl: null,
  },
  pons: {
    label: 'Pons',
    currency: 'ETH',
    chain: {
      id: 4663,
      name: 'Robinhood Chain',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
      blockExplorers: { default: { name: 'Etherscan', url: 'https://robin.etherscan.io' } },
    },
    v3Factory: '0x134216dE473810945cD63d6c874e7a5c42E64ced', // proxy
    v2Factory: '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e',
    v2Router: '0xe33E9E479dF8802cb0866d5d05258bEc4cF62948', // PonsV2LaunchAndBuy
    tokenUrl: (token) => `https://robin.etherscan.io/token/${token}`,
    txUrl: (hash) => `https://robin.etherscan.io/tx/${hash}`,
  },
  // https://docs.flap.sh/en/flap/v2/developers: tax token V3 lewat Portal.newTokenV6, tax 100% ke wallet yang launch
  flap: {
    label: 'Flap',
    currency: 'BNB',
    chain: {
      id: 56,
      name: 'BNB Smart Chain',
      nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
      rpcUrls: { default: { http: ['https://bsc-rpc.publicnode.com'] } },
      blockExplorers: { default: { name: 'BscScan', url: 'https://bscscan.com' } },
    },
    portal: '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0',
    taxTokenImpl: '0x024f18294970B5c76c0691b87f138A0317156422', // alamat token tax V3 wajib berakhiran 7777
    tokenUrl: (token) => `https://flap.sh/bnb/${token}`,
    txUrl: (hash) => `https://bscscan.com/tx/${hash}`,
  },
};

// Akun yang dipantau → platform launch
export const TARGET_PLATFORM = {
  enter_elysium: 'montra',
  ponsdotfamily: 'pons',
  elysium_bio: 'montra',
  robinhood_bio: 'pons',
  bnb_bio: 'flap',
};

// Batas panjang (byte) dari docs Pons; Montra tidak menyebut batas, jadi pakai yang sama.
export const LIMITS = { name: 64, symbol: 16, description: 2048 };

// $TICKER pertama di bio, harus diawali huruf supaya "$100" tidak ikut.
export const tickerFromBio = (bio) => {
  const match = String(bio || '').match(/\$([A-Za-z][A-Za-z0-9]{0,15})(?![A-Za-z0-9])/);
  return match ? match[1].toUpperCase() : '';
};

export const truncateBytes = (text, max) => {
  const enc = new TextEncoder();
  let out = String(text || '');
  while (enc.encode(out).length > max) out = [...out].slice(0, -1).join('');
  return out;
};
