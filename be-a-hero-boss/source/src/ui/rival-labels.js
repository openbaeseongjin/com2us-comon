export const seatColors = ['#85e9a0', '#ff7378', '#75cfff', '#ffd354'];
const names = ['붉은 용사', '푸른 용사', '황금 용사'];
export const rivalName = (seat, online) => (online ? `${seat + 1}번 용사` : names[seat - 1]);
