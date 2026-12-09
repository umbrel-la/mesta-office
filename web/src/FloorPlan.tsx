import { Maximize, Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import type { Resource } from './api'

const statuses = { free: 'Свободно', busy: 'Занято', mine: 'Моя бронь' }

export const Legend = () => <ul className="legend" aria-label="Легенда плана">
  {Object.entries({ ...statuses, selected: 'Выбрано' }).map(([style, label]) =>
    <li key={style}><span className={`swatch ${style}`} />{label}</li>)}
</ul>

function Architecture({ floor }: { floor: number }) {
  return <g className="architecture" aria-hidden="true">
    <rect x="34" y="53" width="712" height="301" rx="6" className="perimeter" />
    <path d="M193 56v153M420 56v153M638 56v153M36 222h710M35 246h638m-251 0v105m251-105v106" className="walls" />
    <path d="M87 53h52m89 0h140m90 0h151m54 0h57M34 96v57m0 113v54m712-252v65m0 155v50" className="windows" />
    <path d="M47 228h687m-687 12h687" className="corridor" />
    <path d="M96 222v-15a15 15 0 0 1 15 15m176 0v-15a15 15 0 0 1 15 15m207 0v-15a15 15 0 0 1 15 15m174 0v-15a15 15 0 0 1 15 15M134 246v14a14 14 0 0 0 14-14m165 0v14a14 14 0 0 0 14-14m178 0v14a14 14 0 0 0 14-14" className="doors" />
    <text x="305" y="83" className="mapping-label">ОТКРЫТАЯ ЗОНА</text>
    <text x="535" y="83" className="mapping-label">{floor === 1 ? 'ТИХАЯ ЗОНА' : 'КОМАНДНАЯ ЗОНА'}</text>
    <g className="facilities" transform="translate(694 127)">
      <rect x="-21" y="-30" width="42" height="46" rx="4" />
      <path d="M-12 9h24m-24-7h24m-24-7h24m-24-7h24m-24-7h24m0 28v-28" />
      <text y="37" className="mapping-label">ЛЕСТНИЦА</text>
    </g>
    <g className="facilities" transform="translate(543 297)">
      <rect x="-88" y="-26" width="176" height="60" rx="10" className="lounge" />
      <path d={floor === 1 ? 'M-70-11h25v12h-25z m150 0h-25v12h25z' : 'M-70-11h38v12h-38z m150 0h-38v12h38z'} />
      <text y="13" className="mapping-label">{floor === 1 ? 'ЛАУНЖ' : 'КОФЕ-ПОИНТ'}</text>
    </g>
    <g transform="translate(712 296)" className="entry">
      <path d="M-8 0h16m-6-6 6 6-6 6" /><text y="20" className="mapping-label">ВХОД</text>
    </g>
    <g transform="translate(705 28)" className="direction">
      <path d="M0 10V-6m-4 5 4-5 4 5"/><text x="14" y="5">С</text>
    </g>
    <text x="38" y="383" className="drawing-note">СХЕМА РАССАДКИ  /  0{floor}</text>
  </g>
}

export function FloorPlan({ floor, resources, selected, readOnly, onSelect }: {
  floor: number; resources: Resource[]; selected?: string; readOnly: boolean; onSelect: (resource: Resource) => void
}) {
  const [zoom, setZoom] = useState(100)
  return <div className="plan-stage">
    <div className="plan-viewport" tabIndex={zoom > 100 ? 0 : undefined} aria-label="Область плана этажа">
      <svg viewBox="0 0 780 399" className="floor-svg" style={{ width: `${zoom}%` }} aria-label={`План этажа ${floor}`}>
        <Architecture floor={floor} />
        {resources.map(resource => {
          const { x, y, width, height, name, id, status, kind, capacity } = resource
          const available = status === 'free' && !readOnly
          const active = selected === id
          return <g key={id} transform={`translate(${x} ${y})`}
            className={`plan-resource ${active ? 'selected' : status}`}
            role="button" aria-label={`${kind === 'room' ? `Переговорная ${name}` : name}, ${statuses[status]}`}
            aria-disabled={!available} aria-pressed={active} tabIndex={0}
            onClick={() => available && onSelect(resource)}
            onKeyDown={event => {
              if (available && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault()
                onSelect(resource)
              }
            }}>
            <title>{name} · {statuses[status]}</title>
            <rect className="resource-shape" width={width} height={height} rx={kind === 'room' ? 10 : 7} />
            {kind === 'desk' ? <>
              <path d={`M${width / 2 - 7} ${height}v5h14v-5`} className="desk-chair" />
              <text x={width / 2} y="22" textAnchor="middle" className="desk-name">{id}</text>
            </> : <>
              <rect x={width / 2 - 13} y={height / 2 - 13} width="26" height="13" rx="3" className="room-table" />
              <path d={`M${width / 2 - 8} ${height / 2 - 16}h4m8 0h4m-16 19h4m8 0h4`} className="room-table" />
              <text x={width / 2} y={height / 2 + 22} textAnchor="middle" className="room-name">{name}</text>
              <text x={width / 2} y={height / 2 + 37} textAnchor="middle" className="room-capacity">{capacity} {capacity === 4 ? 'места' : 'мест'}</text>
            </>}
          </g>
        })}
      </svg>
    </div>
    <div className="zoom" aria-label="Масштаб плана">
      <button type="button" onClick={() => setZoom(Math.max(100, zoom - 25))} disabled={zoom === 100} aria-label="Уменьшить"><Minus size={16} /></button>
      <button type="button" onClick={() => setZoom(Math.min(200, zoom + 25))} disabled={zoom === 200} aria-label="Увеличить"><Plus size={16} /></button>
      <button type="button" onClick={() => setZoom(100)} disabled={zoom === 100} aria-label="Сбросить масштаб"><Maximize size={15} /></button>
    </div>
  </div>
}
