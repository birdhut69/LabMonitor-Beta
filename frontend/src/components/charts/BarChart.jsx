import React from 'react';
import { BarChart as RechartsBarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { Paper, Typography } from '@mui/material';

const BarChart = ({ 
  data, 
  bars = [], 
  xDataKey = 'name', 
  title = '', 
  height = 300,
  showLegend = true,
  showGrid = true,
  layout = 'vertical'
}) => {
  const defaultColors = ['#8884d8', '#82ca9d', '#ffc658', '#ff7c7c', '#a4de6c'];

  return (
    <Paper sx={{ p: 2, height: '100%' }}>
      {title && (
        <Typography variant="h6" gutterBottom>
          {title}
        </Typography>
      )}
      <ResponsiveContainer width="100%" height={height}>
        <RechartsBarChart 
          data={data} 
          layout={layout}
          margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
        >
          {showGrid && <CartesianGrid strokeDasharray="3 3" />}
          {layout === 'vertical' ? (
            <>
              <XAxis type="number" />
              <YAxis dataKey={xDataKey} type="category" width={150} />
            </>
          ) : (
            <>
              <XAxis dataKey={xDataKey} />
              <YAxis />
            </>
          )}
          <Tooltip />
          {showLegend && <Legend />}
          {bars.map((bar, index) => (
            <Bar
              key={bar.dataKey}
              dataKey={bar.dataKey}
              fill={bar.color || defaultColors[index % defaultColors.length]}
              name={bar.name || bar.dataKey}
            />
          ))}
        </RechartsBarChart>
      </ResponsiveContainer>
    </Paper>
  );
};

export default BarChart;
